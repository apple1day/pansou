#!/usr/bin/env bash
# Native macOS/Linux launcher. Bash 3.2 compatible.
# ./start.sh       foreground; ./start.sh -d       background
# ./start.sh --stop
set -euo pipefail

PANSOU_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
cd "$PANSOU_ROOT"
PANSOU_BIN="$PANSOU_ROOT/pansou"
PANSOU_LOG="$PANSOU_ROOT/pansou.log"
PANSOU_PID_FILE="$PANSOU_ROOT/pansou.pid"
PANSOU_LOCK="$PANSOU_ROOT/.pansou-start.lock"
PANSOU_WORK=""
PANSOU_CHILD=""
PANSOU_TAIL=""
PANSOU_DETACHED=false
PANSOU_LOCKED=false
PANSOU_MODE=foreground

case "${1:-}" in
  "") ;;
  -d|--daemon) PANSOU_MODE=background ;;
  --stop) PANSOU_MODE=stop ;;
  *) printf '用法: %s [-d|--stop]\n' "$0" >&2; exit 2 ;;
esac
if [ "$#" -gt 1 ]; then printf '只支持一个启动选项。\n' >&2; exit 2; fi

fail() { printf '错误: %s\n' "$*" >&2; exit 1; }
export PORT="${PORT:-8888}"
PANSOU_STOP_TIMEOUT="${PANSOU_STOP_TIMEOUT:-30}"
PANSOU_START_TIMEOUT="${PANSOU_START_TIMEOUT:-30}"
for pansou_value in "$PORT" "$PANSOU_STOP_TIMEOUT" "$PANSOU_START_TIMEOUT"; do
  case "$pansou_value" in ''|*[!0-9]*) fail 'PORT 和等待时间必须是正整数。' ;; esac
  [ "${#pansou_value}" -le 5 ] && [ "$pansou_value" -gt 0 ] || fail 'PORT 或等待时间超出范围。'
done
[ "$PORT" -le 65535 ] || fail 'PORT 必须在 1–65535 之间。'
PORT=$((10#$PORT))
PANSOU_STOP_TIMEOUT=$((10#$PANSOU_STOP_TIMEOUT))
PANSOU_START_TIMEOUT=$((10#$PANSOU_START_TIMEOUT))

process_running() {
  kill -0 "$1" 2>/dev/null || return 1
  case "$(ps -p "$1" -o stat= 2>/dev/null)" in ''|*Z*) return 1 ;; esac
}

wait_stopped() {
  local pansou_wait_pid="$1" pansou_deadline=$((SECONDS + PANSOU_STOP_TIMEOUT))
  while process_running "$pansou_wait_pid"; do
    [ "$SECONDS" -lt "$pansou_deadline" ] || return 1
    sleep 1
  done
}

cleanup() {
  set +e
  if [ -n "$PANSOU_TAIL" ]; then kill "$PANSOU_TAIL" 2>/dev/null; wait "$PANSOU_TAIL" 2>/dev/null; fi
  if [ -n "$PANSOU_CHILD" ] && [ "$PANSOU_DETACHED" = false ]; then
    if process_running "$PANSOU_CHILD"; then
      kill -TERM "$PANSOU_CHILD" 2>/dev/null
      wait_stopped "$PANSOU_CHILD" || printf '进程 %s 尚未退出，可稍后执行 ./start.sh --stop。\n' "$PANSOU_CHILD" >&2
    fi
    if ! process_running "$PANSOU_CHILD" && [ "$(cat "$PANSOU_PID_FILE" 2>/dev/null)" = "$PANSOU_CHILD" ]; then
      rm -f "$PANSOU_PID_FILE"
    fi
  fi
  if [ -n "$PANSOU_WORK" ]; then rm -rf "$PANSOU_WORK"; fi
  if [ "$PANSOU_LOCKED" = true ]; then rm -f "$PANSOU_LOCK/pid"; rmdir "$PANSOU_LOCK" 2>/dev/null; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

command -v lsof >/dev/null 2>&1 || fail '缺少 lsof，无法安全检查端口占用。'
if [ "$PANSOU_MODE" != stop ]; then
  for pansou_command in go curl cmp; do
    command -v "$pansou_command" >/dev/null 2>&1 || fail "缺少命令: $pansou_command"
  done
fi

# Serialize build/restart operations. Do not race another caller to reclaim a lock.
if ! mkdir "$PANSOU_LOCK" 2>/dev/null; then
  pansou_lock_pid=$(cat "$PANSOU_LOCK/pid" 2>/dev/null || true)
  case "$pansou_lock_pid" in
    ''|*[!0-9]*) ;;
    *) process_running "$pansou_lock_pid" && fail "另一个启动操作正在执行，PID=$pansou_lock_pid" ;;
  esac
  fail "启动锁已存在: $PANSOU_LOCK；若上次启动被强制中断，请确认没有启动脚本运行后清理该锁目录再重试。"
fi
PANSOU_LOCKED=true
printf '%s\n' "$$" > "$PANSOU_LOCK/pid"

listening_pids() {
  { lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true; } | sort -u
}

belongs_to_project() {
  local pansou_pid="$1" pansou_cwd pansou_text
  case "$pansou_pid" in ''|*[!0-9]*) return 1 ;; esac
  [ "$pansou_pid" -gt 1 ] || return 1
  pansou_cwd=$(lsof -a -p "$pansou_pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' || true)
  [ "$pansou_cwd" = "$PANSOU_ROOT" ] || return 1
  pansou_text=$(lsof -a -p "$pansou_pid" -d txt -Fn 2>/dev/null | sed -n 's/^n//p' || true)
  # An earlier build may have replaced the file while its old process stayed alive.
  printf '%s\n' "$pansou_text" | grep -F -x -e "$PANSOU_BIN" -e "$PANSOU_BIN (deleted)" >/dev/null
}

stop_existing() {
  local pansou_owners pansou_pid pansou_saved
  pansou_owners=$(listening_pids)
  # Validate every port owner before sending any signal.
  for pansou_pid in $pansou_owners; do
    belongs_to_project "$pansou_pid" || fail "端口 $PORT 被其他进程占用（PID=$pansou_pid），未停止该进程。"
  done
  pansou_saved=$(cat "$PANSOU_PID_FILE" 2>/dev/null || true)
  if belongs_to_project "$pansou_saved"; then
    pansou_owners=$(printf '%s\n%s\n' "$pansou_owners" "$pansou_saved" | sed '/^$/d' | sort -u)
  fi
  for pansou_pid in $pansou_owners; do
    # Re-check ownership immediately before stopping a process.
    if process_running "$pansou_pid"; then
      belongs_to_project "$pansou_pid" || fail "进程 $pansou_pid 已变化，停止操作已取消。"
      printf '>> 停止旧进程 %s，等待缓存保存和端口释放…\n' "$pansou_pid"
      if ! kill -TERM "$pansou_pid" 2>/dev/null; then
        if process_running "$pansou_pid"; then fail "无法停止进程 $pansou_pid"; fi
      fi
    fi
  done
  for pansou_pid in $pansou_owners; do
    wait_stopped "$pansou_pid" || fail "进程 $pansou_pid 在 ${PANSOU_STOP_TIMEOUT} 秒内未退出，未启动新进程。"
  done
  [ -z "$(listening_pids)" ] || fail "端口 $PORT 尚未释放，未启动新进程。"
  rm -f "$PANSOU_PID_FILE"
}

if [ "$PANSOU_MODE" = stop ]; then
  stop_existing
  printf '>> 本目录的 PanSou 已停止，端口 %s 已释放。\n' "$PORT"
  exit 0
fi

# Preserve the existing native deployment's channel, plugin and cache defaults.
export CHANNELS="${CHANNELS:-tgsearchers7,Aliyun_4K_Movies,yunpanx,yp123pan,yunpanxunlei,tianyifc,peccxinpd,gotopan,PanjClub,baicaoZY,MCPH02,MCPH03,bdwpzhpd,Q66Share,ucwpzy,shareAliyun,Quark_Movies,XiangxiuNBB,ucquark,xx123pan,yingshifenxiang123,zyfb123,Lsp115,taoxgzy,Channel_Shares_115,vip115hot,wp123zy,yunpan139,yunpan189,yunpanuc,yydf_hzl,leoziyuan,yoyokuakeduanju,TG654TG,QukanMovie,yeqingjie_GJG666,movielover8888_film3,Baidu_netdisk,D_wusun,FLMdongtianfudi,KaiPanshare,rjyxfx,PikPak_Share_Channel,newproductsourcing,QuarkFree,yunpanNB,kkdj001,xxzlzn,pxyunpanxunlei,jxwpzy,kuakedongman,xiangnikanj,solidsexydoll,guoman4K,zdqxm,kduanju,cilidianying,CBduanju,SharePanFilms,dzsgx,BooksRealm,douerpan,Netdisk_Movies,yunpanquark,ciliziyuanku,jzmm_123pan,wpan8,mqte5,regengguangya,regeng115,regeng123,yy80986098,pan_guangya,guangyapan_episode,guangya_hdhive,guangyapindao,quark_res,domgmingapk,dianying4k,tgbokee,ucshare,gokuapan,WFYSFX03,gimy100,gimy115iso,fcij5,xvth5,xuexiziliaobaibaoku,phzvip,jdbigdiscount,youxigs,zhoulanziyuan,seedhub_pro,jnjy_5,xxziliao,wpzyk,ruanjianfenxiang77,jpnd5,XunLeiPinDao,a123fxme,WPpindao,kuyupan,djya5,zh_vip,gdsharing,guangyaya2026,alyp_17362,baidyunpan,yunpans,rbzhwpzy,Panzi88com}"
export ENABLED_PLUGINS="${ENABLED_PLUGINS:-dyyjpro,duoduo,djgou,feikuai,gaoqing888,hdmoli,haitunsou,hunhepan,ikantv,jutoushe,kkv,dy4k,libvio,lingjisp,lou1,melost,meitizy,miosou,nyaa,ouge,panlian,pansearch,qqpd,quark4k,quarksoo,quarktv,sousou,thepiratebay,ting77,wanou,weibo,xb6v,xiaokupan,xiaozhang,xiaoyu,yingso,yulinshufa,yunso,yunsou,zlxapp,zxzj,rrbt,quarkres,diduan,huban,labi,muou,shandian,zhizhen,clxiong,cyg,jsnoteclub,duanjuw,dyyj,nsgame,cldi,clmao,susu,u3c3,5266ys,dygang,leso,btbtlb,aipan,sopanya,hjzhencai,pan365,buerchen,erxiaopan,488run,woniu}"
export CACHE_ENABLED="${CACHE_ENABLED:-true}"
export CACHE_PATH="${CACHE_PATH:-./cache}"
export CACHE_MAX_SIZE="${CACHE_MAX_SIZE:-100}"
export CACHE_TTL="${CACHE_TTL:-60}"
export ASYNC_PLUGIN_ENABLED="${ASYNC_PLUGIN_ENABLED:-true}"
export ASYNC_RESPONSE_TIMEOUT="${ASYNC_RESPONSE_TIMEOUT:-4}"
export ASYNC_MAX_BACKGROUND_WORKERS="${ASYNC_MAX_BACKGROUND_WORKERS:-20}"
export ASYNC_MAX_BACKGROUND_TASKS="${ASYNC_MAX_BACKGROUND_TASKS:-100}"
export ASYNC_CACHE_TTL_HOURS="${ASYNC_CACHE_TTL_HOURS:-1}"

grep -Fq 'id="theme-select"' web/static/index.html && grep -Fq 'id="export-button"' web/static/index.html || fail '当前源码缺少主题或导出入口，请先更新 main。'
PANSOU_WORK=$(mktemp -d "$PANSOU_ROOT/.pansou-build.XXXXXX")
printf '>> 使用 Go 1.25.3 编译 PanSou（包含网页资源）…\n'
# Always invoke Go: its build cache handles unchanged files, including go:embed.
# Build before stopping the old service, and do not alter global Go settings.
if ! GOTOOLCHAIN=go1.25.3 CGO_ENABLED=0 go build -ldflags="-s -w" -o "$PANSOU_WORK/pansou" .; then
  fail '编译失败，未停止旧服务，也未替换原二进制。'
fi
stop_existing
mv -f "$PANSOU_WORK/pansou" "$PANSOU_BIN"

printf '>> 正在启动并核验页面…\n'
if [ "$PANSOU_MODE" = background ]; then
  nohup "$PANSOU_BIN" > "$PANSOU_LOG" 2>&1 < /dev/null &
else
  "$PANSOU_BIN" > "$PANSOU_LOG" 2>&1 < /dev/null &
fi
PANSOU_CHILD=$!
printf '%s\n' "$PANSOU_CHILD" > "$PANSOU_PID_FILE"

assets_match() {
  local pansou_asset pansou_route
  for pansou_asset in index.html theme.js app.js styles.css; do
    pansou_route="/ui/$pansou_asset"
    [ "$pansou_asset" != index.html ] || pansou_route=/
    curl --noproxy '*' --connect-timeout 1 --max-time 2 -fsS \
      "http://127.0.0.1:${PORT}${pansou_route}?ui_check=$PANSOU_CHILD" \
      -o "$PANSOU_WORK/$pansou_asset" 2>/dev/null || return 1
    cmp -s "$PANSOU_WORK/$pansou_asset" "$PANSOU_ROOT/web/static/$pansou_asset" || return 1
  done
}

pansou_ready=false
pansou_deadline=$((SECONDS + PANSOU_START_TIMEOUT))
while [ "$SECONDS" -lt "$pansou_deadline" ]; do
  process_running "$PANSOU_CHILD" || break
  if [ "$(listening_pids)" = "$PANSOU_CHILD" ] && assets_match && process_running "$PANSOU_CHILD" && [ "$(listening_pids)" = "$PANSOU_CHILD" ]; then
    pansou_ready=true
    break
  fi
  sleep 1
done
if [ "$pansou_ready" != true ]; then
  tail -n 40 "$PANSOU_LOG" >&2
  fail "新服务未通过检查（PID=$PANSOU_CHILD），请查看 $PANSOU_LOG"
fi

printf '>> 启动成功，PID=%s，日志: %s\n' "$PANSOU_CHILD" "$PANSOU_LOG"
printf '>> 已验证：新进程监听端口，黑夜模式和导出页面资源与当前源码一致。\n'
printf '>> 服务地址: http://localhost:%s\n' "$PORT"
if [ "$PANSOU_MODE" = background ]; then
  PANSOU_DETACHED=true
  exit 0
fi

# Release the startup lock before the foreground wait so --stop remains usable.
rm -f "$PANSOU_LOCK/pid"
rmdir "$PANSOU_LOCK"
PANSOU_LOCKED=false
tail -n +1 -f "$PANSOU_LOG" &
PANSOU_TAIL=$!
wait "$PANSOU_CHILD"
