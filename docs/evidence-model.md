# 证据模型与台架使用说明

本台架把一次窗口签批拆成**四类相互独立、各自摘要留痕的记录**，核验引擎只做交叉判定，
不把任何一类记录合并替代另一类：

| 记录 | 载体 | 关键字段 | 回答的问题 |
| --- | --- | --- | --- |
| 原文 `text` | 真实 UTF-8 字节（`assets/*.txt` 或加载的文件） | `docId/revision/sha256/bytesBase64` | 当事人到底看到/确认的是哪一版哪些字 |
| 签批栏 `column` | 独立清单（资料 `clauses` 或加载时排版） | `docId@rev#block`、`bounds=[x,y,w,h]`、绑定行文本、`scope` | 哪一栏对应哪一条条件、区域在哪 |
| 实显 `display` | 设备/观察端回传 | `mode=sent\|observed\|confirmed`、`session`、`viewport`、`zoom/scroll/cssViewport`、截图摘要 | 板上**实际**显示了什么区域、缩放裁切滚动如何 |
| 笔迹接触 `contact` | UTF-8 JSONL 帧 | 身份键 `panel\|boot\|stroke`、`seq/phase/point`、校准映射、`status=complete\|half` | 哪次接触真实采到了完整笔迹，哪次只是半笔 |

确认 `confirmation` 只是对上述记录的一次**引用与绑定**：

- `granularity=column`（一处勾选/栏目签批）：只绑定一个 `targets[].block`，
  要求该栏被实显视口**完整覆盖**、引用的接触全部 `complete` 且映射坐标落在栏内、
  接触采集上下文的文档版本与确认版本一致。
- `granularity=page`（整页签批）：同时绑定实显范围、签批区 `pageSign` 与
  该版全部 `required` 条件栏的原文文本。

## 坐标链（可追查）

1. 设备帧坐标是硬件刻度 `point=[tx,ty]`；校准记录给出 `penRange`、面板 `size`、
   `scale`、`offset`：

   ```
   page = (tick - lo) / (hi - lo) * panelSize * scale + offset
   ```

   已用 `data/inputs.json` 核对：`P1|h0|r8` 的两点映射到
   `(127.4,273.0)`、`(160.0,282.9)`，正落在 `F33@1#receipt` 栏 `[80,180,320,140]` 内。
2. `clause.bounds` 与 `display.viewport` 同在“页面逻辑像素”帧，区间左闭右开；
   `fullyContains(viewport, column.bounds)` 判定该条件是否被看全。
3. 浏览器签批板用 DOM 实测把指针位置换算回同一帧，再用逆仿射编码成刻度帧；
   缩放 `zoom`、滚动 `scroll`、CSS 视口 `cssViewport` 随实显记录留存，
   并生成 PNG（浏览器）或 SVG（无头剧本）裁切截图，截图字节另算 SHA-256。

## 关键边界规则（对应题面陷阱）

- **重连半笔不合并**：接触身份含 `boot`。资料中 `h0/r8`（down+up，完整）与
  重连后 `h1/r8`（仅 down，半笔，stroke 名复用）是两条接触；同
  `(panel,boot,stroke,seq)` 的重复帧幂等去重。半笔永远不能生成确认。
- **`sent` 不是实显**：旧板 `attestation=none`，电脑的发送记录只证明发过页面；
  rev2 的 `P1-105 sent` 不能证明板上显示了 rev2。需要 `observed` 现场实显事实
  （台架签批页可产出实测视口+截图见证），或换 `attestation=visible` 的新板 P2
  取得 `confirmed`（含会话、页面摘要、视口、完整笔序）。
- **旧轨迹不能贴新文件**：核验推断每个接触采集时同面板最近的显示上下文，
  其文档摘要必须等于确认目标版本；`h0` 属于 F33 r1，用于 r2 即被
  `contact-context` 拦截，几何检查也会指出其不在 return 栏。
- **回执不替代表达**：`acks` 只记录收件回执；核验引擎不读取 ACK 来判定确认有效性。
- **袋不可变、追加另封**：袋是含逐包 digest 与袋总摘要的封存包；封存后同 ID 拒绝再封。
  追加一页/新版只能封新袋（B18/B19/B21…），旧袋文件仍按原字节与原摘要查证。
- **乱序到达与收件门禁**：收件端逐包校验 digest 并物化；在确认所需的
  原文/实显/笔迹包到齐并核验通过前，关联业务案件的放行请求返回
  `409 case-gate-blocked`。剧本按 `data/inputs.json` 的 `bagTravel` 时间窗安排
  “笔迹先于显示（t=118 vs 175）”“新条款说明先于旧原文（t=130 vs 160）”。
- **每一栏保留可继续边界**：`receipt@F33-1` 独立确认成立后，器材实物交付案件
  `CASE-EQUIP-01` 可在窗口二核验放行并办结，无需重签被修改的 `return` 栏；
  `return@F33-2` 由 P2 补签后另案放行；`F33-3` 仅到更正说明时继续挂起待确认。

## 运行

```bash
npm ci --offline --ignore-scripts --no-audit   # 无运行时依赖
npm test          # 既有资料测试 + 证据引擎单元测试 + 80 项端到端剧本测试
npm run analyze   # 回放 data/inputs.json，打印每条接触/显示的结论与三种判定
npm run demo      # 双窗口 HTTP 台架完整剧本（临时目录、随机端口、退出码即结果）
npm start         # 控制台 http://127.0.0.1:8787/ ；签批板 /pad.html
```

`npm start` 可用 `PORT`、`HOST`、`BENCH_HOME`、`BENCH_STATION` 覆盖。
控制台内可：载入资料/新文件 → 在②发送页面并打开签批板 → 办事人在板上书写或
生成合成笔迹并提交 → ③选择记录形成确认、查看逐项核验 → ④封存袋、下载 `.bag.json`、
模拟乱序投递到窗口二或导入袋文件 → ⑤切换窗口二发起新核验请求、放行/办结案件 →
⑥查看事件与请求审计。

命令行 `npm run demo` 会启动两个相互独立的 Bench（各自状态目录与 HTTP 端口），
窗口二只通过袋包接收证据；Act 7 还会用第三个全新 Bench 直接读取磁盘上的 B17
袋文件完成核验，证明袋是自包含的交接凭据。

## 目录

```
server/app.mjs        HTTP 路由、静态托管、错误处理
server/main.mjs       npm start 入口
lib/bench.mjs         台架状态机、持久化、API 业务操作
lib/verify.mjs        交叉核验引擎与站点报告
lib/bags.mjs          离线袋/包封装、digest、整袋校验
lib/layout.mjs        坐标映射、笔序分组、合成笔迹（浏览器同构复用）
lib/page-view.mjs     版面模型（DOM 与 SVG/PNG 截图共用）
lib/crop-svg.mjs      无头剧本的 SVG 裁切证据
lib/scenario.mjs      端到端演练剧本（demo 与测试共用）
web/                  办事员控制台 index.html/app.js 与签批板 pad.html/pad.js
scripts/              inspect / analyze / demo / build-check
test/                 资料测试、传输测试、证据单元测试、剧本测试
```
