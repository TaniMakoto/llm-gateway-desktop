# 个人网关服务端

同一套 Rust 引擎处理桌面与服务端的模型路由、协议转换、工具调用、流式输出和故障切换。桌面版仍是默认构建。服务端使用独立的数据卷和 Web 控制台，适合个人的手机、电脑和服务器分别接入。两端不自动同步密钥或配置。

## 部署

在 Linux 主机上安装 Docker Engine 和 Compose v2。以下命令在项目根目录运行。按主机权限决定是否在 Docker 命令前加 `sudo`。

```sh
docker compose up -d --build --wait
docker compose ps
```

在 ARM64 上还可以下载 GitHub Actions 的 `linux-arm64-docker` 构件，解压后在其中执行下列命令。使用预构建镜像时，后续更新也要加载新镜像，并沿用同一镜像名称。

```sh
sha256sum -c SHA256SUMS
docker load -i gateway-arm64.tar.gz
GATEWAY_IMAGE=llm-gateway-server:arm64 docker compose up -d --no-build --wait
```

网关容器使用 Linux 主机网络和非特权 UID 10001。三个监听器均固定在 `127.0.0.1`。端口冲突时可在项目根目录的 `.env` 调整下表中的变量，再运行 Compose。请勿将这些端口加入公网入站规则。

| 默认端口 | 变量 | 用途 |
| --- | --- | --- |
| 10888 | `GATEWAY_API_PORT` | 私有模型 API。仅 `GET /health` 免鉴权 |
| 10889 | `GATEWAY_ADMIN_PORT` | 管理页面与 `/manage/*`。管理操作要求专用令牌 |
| 10890 | `GATEWAY_EDGE_PORT` | 本机 HTTPS 反向代理的后端。默认关闭，仅允许模型列表和推理请求 |

## 首次登录

先在可信的服务器终端执行 `docker compose exec -T gateway cat /data/admin.token`，将管理令牌存入密码管理器。令牌只用于管理页面登录，请勿放进 URL、工单、日志或截图。页面只在内存中保留登录状态，刷新或退出后需要重新输入。

以下两种接入方式都使用 **10889 管理、10888 模型**。选择其中一种即可。

### Tailscale 私网

服务器和客户端加入同一个受信任的 Tailscale 网络后，在服务器执行以下命令。先用 `tailscale serve status` 检查端口是否已有其他用途，并将组网访问权限限制到你的设备。仅使用 [Tailscale Serve 的 TCP 转发](https://tailscale.com/docs/reference/tailscale-cli/serve)，不要启用 Funnel。

```sh
sudo tailscale serve --bg --tcp=10889 tcp://127.0.0.1:10889
sudo tailscale serve --bg --tcp=10888 tcp://127.0.0.1:10888
tailscale ip -4
```

把 `<私网 IP>` 替换为最后一条命令显示的地址。打开 `http://<私网 IP>:10889/`，登录后可在 **接入与公网** 复制 `http://<私网 IP>:10888/v1`（OpenAI）或 `http://<私网 IP>:10888`（Anthropic）。如果通过环境变量修改了网关端口，转发的两端也要改成对应的同一端口。

### SSH 隧道

在个人电脑建立隧道并保持窗口打开。将示例主机名和用户替换成实际值。使用跳板机时可以在目标前加 `-J user@jump.example.org`。

```sh
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:10889:127.0.0.1:10889 \
  -L 127.0.0.1:10888:127.0.0.1:10888 user@server.example.org
```

打开 [本地管理面板](http://127.0.0.1:10889/)。若桌面版已占用本机端口，可在支持其他回环地址的系统上把两行 `-L` 左侧的地址改成 `127.0.0.2`，右侧仍为 `127.0.0.1`。此时打开 `http://127.0.0.2:10889/`。

### 配置应用

在 **供应商与路由** 中添加 HTTPS 上游地址、上游密钥、模型 ID、协议和本地别名。多个供应商使用相同别名即组成候选线路。可以调整优先级、轮询或按未完成请求数分流。保存即应用，更改上游地址需重新填入密钥。

在 **应用密钥** 为每个应用生成不同的密钥，立即保存。服务端只保存摘要，遗失后需撤销并重新签发。默认仅限私网。使用上述同端口转发时，从 **接入与公网** 复制对应协议的地址。模型名使用本地别名。请求只携带一种凭据，使用 `Authorization: Bearer <应用密钥>` 或 `x-api-key`。远程设备可建立自己的隧道，或使用下方的公网模式。

### 从桌面版首次导入路由

仅用于已启动过、路由配置仍为空的个人服务器。先备份服务端数据卷，停掉网关，保持原有的管理令牌、应用密钥和公网策略。不要把桌面数据库、诊断日志或本地网关密钥上传到服务器。

离线命令 `gateway-server --import-desktop` 从标准输入读取一个不超过 8 MiB 的 UTF-8 JSON 对象。用可信的迁移程序在本机只读获取桌面配置，选出 `schemaVersion`、`providers`、`routingPolicies`、`routingWeights` 和 `modelRegistryOverrides` 五个字段。如果有与数据库版本匹配的 `model-registry.overrides.json`，使用其中的 `overrides`。数据包含上游密钥和自定义请求头，只通过受保护的管道传输，不要打印、存入仓库、作为命令行参数或交给 CI。

在 Compose 项目目录执行 `docker compose stop gateway`。通过 SSH 将上述数据直接送到 `docker compose run --rm --no-deps -T gateway --import-desktop` 的标准输入。导入命令不监听网络，遇到已有路由会拒绝覆盖。执行 `docker compose up -d --no-build --wait gateway` 恢复服务，在面板核对供应商、路由策略、模型别名及覆盖数量。

导入保留供应商顺序和高级参数，关闭请求体录制，自动停用 HTTP 线路和没有模型的草稿。服务器的 `localhost` 指向服务器自身。需使用桌面上的模型时，先提供服务器可访问的可信 HTTPS 地址。修改上游地址后，旧密钥、自定义请求头和模型缓存不会随之迁移。并发上限填 0 表示只受网关总上限约束。

### 查看模型能力

打开 **模型能力**，按别名、上游模型名或供应商搜索。展开 **查看来源**，可以查看上下文、最大输出、输入类型和推理档位各自采用的值，以及内置目录、上游缓存、全局覆盖和路由覆盖的声明。停用线路保留在详情中，不影响客户端看到的能力。

- **有差异** 表示来源或启用线路声明不同。多个启用线路共用别名时，网关取最小限额和共同选项。若显示 **能力冲突**，请核对上游声明和覆盖设置，必要时拆分别名。
- **待补全** 表示部分信息未知。如果任一启用线路没有相应声明，网关会在 `/v1/models` 中省略该字段。未知不能用来判断上游不支持某项功能。
- **刷新上游** 使用服务器已保存的供应商密钥读取该供应商的模型列表。仅允许同源 HTTPS 地址，不跟随跳转。刷新失败保留缓存，不进行付费推理。识别本身使用本地数据，不会定时访问供应商。
- **高级设置** 用于按规范模型名覆盖一个或多个字段。留空表示继承，点击 **全部恢复自动** 后再保存可移除全局覆盖。上游限制仍然有效，推理档位优先使用上游明确提供的选项。旧版单条路由覆盖的优先级最高，可单独清除。

Web 管理端立即保存更改，桌面端则需保存草稿。两边使用独立配置，不会相互同步。

## 可选公网访问

只把模型路径交给 HTTPS 反向代理。管理面板仅通过受信任的私网或 SSH 隧道访问。不要把 10888 或 10889 配进公网站点，也不要让外部请求自行决定协议头。代理与网关需位于同一台可信主机。

### 独占域名与端口

适用于主机的 80 和 443 空闲且域名已解析到此主机的情形。确认主机和云端防火墙允许所需的 HTTP 与 HTTPS 访问。将以下两行写入 `.env`，替换为自己的域名。

```ini
PUBLIC_DOMAIN=api.example.org
GATEWAY_PUBLIC_BASE=https://api.example.org
```

运行 `docker compose --profile https up -d --build --wait`。自带的 [Caddyfile](../server/Caddyfile) 只转发五个模型接口。预构建镜像使用前述 `GATEWAY_IMAGE` 和 `--no-build`。在更改配置时继续带上 `--profile https`。使用自动证书前请检查 [Caddy 的 HTTPS 要求](https://caddyserver.com/docs/automatic-https)。

### 与现有 HTTPS 站点共用域名

沿用现有反向代理，跳过 Compose 的 https 配置。将 `GATEWAY_PUBLIC_BASE=https://example.org/llm` 写入 `.env` 并重新运行网关容器。将以下匹配规则放进对应 HTTPS 站点，保留路径前缀。先验证配置和其他路径，再按现有服务的方式加载。

```caddyfile
@personalGateway {
    host example.org
    method GET POST
    path /llm/v1/models /llm/v1/chat/completions /llm/v1/responses /llm/v1/responses/compact /llm/v1/messages
}
route @personalGateway {
    request_body {
        max_size 16MB
    }
    reverse_proxy 127.0.0.1:10890 {
        header_up Host {host}
        header_up X-Forwarded-Proto https
        header_up -Proxy-Authorization
        header_up -Cookie
        header_down Cache-Control no-store
        flush_interval -1
    }
}
```

### 开关和鉴权

创建一把勾选 **允许这把密钥从公网调用** 的应用密钥。在 **接入与公网** 确认 HTTPS 地址并开启公网。这个开关只改访问策略，DNS、证书和防火墙由部署环境管理。未设置 `GATEWAY_PUBLIC_BASE` 时，面板允许手填使用根路径的域名。

- 共享站点示例的 OpenAI 地址为 `https://example.org/llm/v1`，Anthropic 地址为 `https://example.org/llm`。独占域名模式没有 `/llm` 前缀。
- 检查 `GET /llm/v1/models`。关闭时返回 404。开启后无密钥返回 401，仅私网密钥返回 403，授权密钥返回 200。管理和健康检查路径不应转发。
- 关闭或撤销会拒绝新请求，已开始的响应可继续输出。撤销最后一把有公网权限的密钥时自动关闭公网。策略和限额在重启后保留。
- 每把密钥的分钟额度包含模型列表请求。每日推理额度按 UTC 零点重置，计入通过鉴权和额度检查的推理请求，包括失败请求。一次请求内的上游切换只占一次。达到额度或总并发限制时返回 429。请求上限无法保证费用上限，请同时设置供应商预算。
- 网关最多同时处理 48 个请求，上传及解压后的大小各限 16 MiB。代理可进一步限制。运行概览显示最终结果，上游某次失败后仍可能切换成功。

## 数据和维护

- Compose 的 `gateway_data` 卷含管理令牌、SQLite 配置、上游密钥和请求元数据。应用密钥使用摘要存储。上游调用需要可读取的上游密钥，卷和备份均按敏感数据保护。服务端关闭请求正文录制。使用量明细按 30 天周期归档。
- 备份前停掉网关，使用有权限的账号对整个卷做加密备份，保留 UID 和权限，再恢复运行。更新前保留可用镜像和备份。停止服务用 `docker compose stop gateway`，不要删除卷。
- 管理令牌轮换时，在可信终端执行以下操作。重启时服务生成新令牌，旧令牌失效。正常使用时不需要轮换数据卷。

```sh
docker compose exec -T gateway sh -ec 'rm /data/admin.token'
docker compose restart gateway
docker compose exec -T gateway cat /data/admin.token
```

## 开发与验证

`src-tauri/headless` 是独立可执行包，依赖关闭桌面功能的共享库。`src-tauri/src/server` 负责鉴权、访问策略、管理 API 和用量归属。`server/web` 随二进制一同打包，不依赖外部站点。Linux 开发环境可执行 `bash server/check.sh`。调试构建仅额外允许 `http://127.0.0.1` 作为本机测试上游。测试会使用临时数据库和模拟密钥，覆盖独立监听、密钥撤销、路径隔离、配额、重启、流式输出和工具调用。
