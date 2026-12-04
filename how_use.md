# 本地启动

```bash
./start.sh -d
```

打开 <http://localhost:8888>。右上角可切换深色模式；搜索后可导出全部链接。

每次启动都会使用 Go 1.25.3 构建（自动使用 Go 缓存），等待本目录的旧进程退出，并检查新页面后再报告成功。首次可能需要下载该工具链。现有频道、插件、缓存默认值保留，也可通过环境变量覆盖。

## 常用命令

```bash
./start.sh
./start.sh --stop
tail -f pansou.log
```

前台运行时按 Ctrl+C 停止。后台更新后再执行 `./start.sh -d` 即可重编译并重启。

## 从旧的本地脚本迁移（仅一次）

先备份原有未纳入 Git 的 `start.sh`，避免拉取时同名文件冲突：

```bash
mv -n start.sh "start.sh.local-backup.$(date +%Y%m%d-%H%M%S)"
git fetch https://github.com/apple1day/pansou.git main
git switch main
git merge --ff-only FETCH_HEAD
bash start.sh -d
```

若有自定义代理等配置，可从备份中取出对应环境变量。不要继续运行旧备份脚本。

## 单独编译

当前 Sonic 1.14.0 与 Go 1.26 的构建条件不兼容，手动编译也应指定工具链：

```bash
GOTOOLCHAIN=go1.25.3 CGO_ENABLED=0 go build -o pansou .
```

端口被其他程序占用或旧进程未按时退出时，脚本会停止并提示，不会强制结束其他程序。等待时间可用 `PANSOU_STOP_TIMEOUT`、`PANSOU_START_TIMEOUT` 调整，默认各 30 秒。
