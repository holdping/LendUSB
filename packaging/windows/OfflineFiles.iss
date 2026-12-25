; 离线专用输入，保留原厂字节与签名，仅由已校验的临时提取路径调用。
; 不允许通配符、额外文件或安装时从磁盘旁加载同名安装程序。
[Files]
Source: "{#hostPath}"; Flags: dontcopy nocompression
Source: "{#clientPath}"; Flags: dontcopy nocompression
Source: "{#webviewPath}"; Flags: dontcopy nocompression
