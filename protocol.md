# 设备及台架资料

display hash 采用 SHA-256 对 assets 文件实际字节。panels.legacy 的 attestation=none 意味电脑需另找现场实显事实。modern 的 visible 报 document、revision、sha256、viewport、session。pen 的帧按 UTF-8 JSONL，坐标单位是硬件刻度，笔序按 panel、boot、stroke 与 seq，phase down/move/up。viewport 采用 [x,y,width,height] 的左闭右开像素，coordinates 给像素与刻度映射。clauses 固定读取时须核对哪些 block 实际看全。独立确认不会替其他条款签批。离线袋各包以 bag、kind、id、digest 字段表明原文、实显或笔序交付，bagTravel 为段落到达的历史接触窗口。digest 采用实际片内容 SHA-256。证据轨迹为纯合成笔迹。
