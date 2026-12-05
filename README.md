# 实体签批板页面见证与离线交付 · 本地办件台架

用 Node.js 22 标准库实现的本地窗口办件台架：办事人在模拟手写签批板上真实看到
两页交接说明的版面并提交一次合成笔迹；办事员把**实际取得**的原文、裁切实显证据、
签批栏与笔迹节封入离线回执袋，下一窗口用袋内证据逐字节核验可继续受理的范围。
所有笔迹均为确定性合成笔迹，项目不包含任何真实签名。

证据模型、坐标链与全部边界规则见 [`docs/evidence-model.md`](docs/evidence-model.md)；
设备来件字段约定见 [`protocol.md`](protocol.md)，合成记录见 `data/inputs.json`，
原文样本在 `assets/`。

## 快速开始

```bash
npm ci --offline --ignore-scripts --no-audit   # 无第三方运行时依赖
npm test          # 9 个测试：资料不变量、本机字节通道、证据引擎、80 项端到端剧本
npm run demo      # 双窗口 HTTP 台架完整剧本，80 项断言，退出码表示成败
npm run analyze   # 回放 data/inputs.json，打印接触/显示/三种确认判定
npm start         # 办事员控制台 http://127.0.0.1:8787/
                  # 模拟签批板 http://127.0.0.1:8787/pad.html
```

`npm start` 首次启动会自动把 `data/inputs.json` 与 `assets/` 载入台架状态目录
（默认 `.bench/`，可用 `BENCH_HOME` 覆盖；端口用 `PORT`）。

容器：`docker build -t document-signing-pad-proof .` 后
`docker run --rm --network none document-signing-pad-proof`（容器默认运行 `npm test`，
环回通道与临时目录均可在无网络下工作）。

## 台架演练的故事线（`npm run demo` 自动核对）

1. **资料载入**：P1 旧板（`attestation=none`，1920×1080，刻度 0–16383，scale 0.75/offset [0,100]）
   与 P2 新板（`visible`，1280×1024，0–32767）；F33 r1《当班归回》36 字节、
   r2《在两日内归回》42 字节，SHA-256 与清单一致。
2. **第一栏独立确认**：P1 上 `h0/r8` 是 down→up 完整接触，校准映射两点都落在
   `receipt` 栏 `[80,180,320,140]`；配合 at=71 的 `observed` 实显记录 P1-71，
   确认的原文逐字是“确认收到器材”——只绑定这一条条件。
3. **重连半笔陷阱**：at=110 的 `h1/r8` 是新 boot、仅 down 的半笔（stroke 名复用 r8），
   与 `h0/r8` 是两条接触；重发同帧幂等去重。半笔 + 仅 `sent` 的 rev2 记录不能形成确认；
   把 h0 旧轨迹贴到 r2 会被 `contact-context`（采集版本不一致）与几何检查拦截。
4. **离线袋乱序交接**：B17 含 `T-F33-1` 原文包、`P1-71` 实显包、`h0-r8` 笔迹包与
   handoff 交接包；B18 是 F33-2 更正说明袋。窗口二（独立状态目录的第二个服务）按
   `bagTravel` 时间窗收包：交接→笔迹(t=118)→新条款说明(t=130)→旧原文(t=160)→
   实显(t=175)。任何证据未齐时案件放行返回 409；篡改包被 digest 拒绝。齐套后
   `CASE-EQUIP-01` 放行并办结——不相关的器材实物交付不必等 return 重签。
5. **新板补签修改条款**：P2 以新会话 `V2-LIVE-01` 实显 F33 r2（视口
   `[100,0,720,650]` 完整覆盖 return 栏，附 zoom/scroll/PNG 裁切证据），
   提交 3 个合成完整笔序，形成 `C-F33-2-return-P2LIVE`（确认文本“在两日内归回”），
   封 B19 经乱序投递后在窗口二核验放行 `CASE-RETURN-01`。
6. **加载新文件与整页签批**：加载全新 F40（两条必备条件 + `pageSign` 签批区），
   P2 实显 `[0,120,820,560]`，一次整页签批同时绑定显示范围与两条条件原文，封 B20 交接。
7. **旧袋不可变**：B17 磁盘文件在后续全部操作后字节不变；第三个全新窗口 C 仅凭
   B17 `.bag.json` 就核验出唯一可通行的 receipt@r1 并独立放行。
8. **持续边界**：F33 r3（“需在三个工作日内归回”）仅经 B21 更正说明到达窗口二、
   P1 只有 `sent`，新查询仍把 `F33 r3/return` 列为待当事人确认；每次查询生成新
   requestId 并留审计。

## 人工操作路径（Web UI）

- **办事员控制台** `/`：载入资料/加载新 `.txt`；查看原文、签批栏、面板校准；
  向板发送页面（生成 `sent`）或打开签批板；查看笔迹接触与 JSONL；
  选择记录逐项核验形成确认；封存袋、下载 `*.bag.json`、一键模拟乱序投递到窗口二
  或导入袋文件；切换“窗口二”发起新核验请求；案件放行/办结；查看事件与请求审计。
- **模拟签批板** `/pad.html?panel=P2&doc=F33&rev=2`：页面按真实版面渲染原文与
  签批栏，可缩放、滚动（HUD 实时显示逻辑视口/zoom/scroll）；在高亮栏内用鼠标/触屏
  书写，或点“生成合成勾选/合成签名”；提交时自动回传实显视口、变换元数据、
  PNG 裁切截图、会话与完整笔序帧，并调用同一设备提交 API 形成确认、展示逐项核验结果。

## 脚本与测试

- `npm run build`：对 `server/lib/scripts/web/test` 全部 JS/MJS 做 `node --check`。
- `npm run inspect [file.json]`：查看来件类型与条数（原有资料浏览脚本）。
- `npm test`：`node --test` 运行 `test/` 下全部测试；其中
  `test/scenario.test.mjs` 以静默方式运行完整剧本并要求全部核对项通过。

## 环境约定

Node.js 22.14+（`<23`），仅使用标准库与本机 loopback；状态与袋文件默认写
`.bench/`（已 gitignore），演练产物在系统临时目录。项目不依赖网络即可运行测试。
