/**
 * 使用生产静态资源和受控的 IPC 响应复现双机交互，禁止访问真实网络和写入硬件。
 * 从仓库根目录运行，需安装 Playwright 与 Chromium。
 */
const { chromium } = require("playwright");
const path = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const findings = [];
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1220,height:760}});
    const errors = [];
    page.setDefaultTimeout(8500);
    page.on('pageerror', e=>{errors.push(e.message);console.log(e.message)});
    /* 仅加载本地构建目录的资源，任何外部请求都终止。 */
    await page.route("**/*", route=>{
      const {hostname,pathname} = new URL(route.request().url());
      if(hostname!=="portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({path:path.join(__dirname,"../dist",pathname==="/"? "index.html":pathname)});
    });
    /* 在加载应用之前注入测试专用 IPC 边界，真实 Agent 不参与此测试。 */
    await page.addInitScript(()=>{
      const host = "192.168.88.21";
      const device = {id:"opaque-id", busid:"7-3", vidPid:"045e:028e", name:"支持 Windows 的 XBOX 360 手柄", allowed:true, forced:false, state:"available",client:null};
      window.calls=[];
      window.devices=[device,{...device,id:"other",busid:"7-4"}];
      window.ports=[];
      window.__TAURI_INTERNALS__ = {invoke:async (cmd, args)=>{
        if (cmd==="agent_ipc_status" && window.lostAgent) throw {detailId:"sim",code:"TRANSPORT_UNAVAILABLE",message:"会话丢失"};
        if (cmd==="agent_ipc_status") return {connected:true, protocolVersion:1, appVersion:"0.3.0",resident:true,trayActive:true,platform:"WINDOWS",addresses:["192.168.88.12"],hostTool:true,clientTool:true,endpoint:"stdio://usbbridge-agent"};
        const {command,payload}=args;
        window.calls.push(command);
        switch(command){
        case "DEVICE_LIST": return window.devices;
        case "DISCOVER_HOSTS":
          if(window.scanning) throw {detailId:"sim",code:"DRIVER_BUSY",message:"扫描冲突"};
          window.scanning=true;
          await new Promise(done => setTimeout(done,850));
          window.scanning=false;
          return [{name:"Windows 电脑",host,appVersion:"0.3.1"}];
        case "PEER_VERSION": return window.legacy ? null : "0.3.1";
        case "RECOVERY_LIST": return window.recovery || [];
        case "DISMISS_RECOVERY":
          if(window.dismissFailed) throw {detailId:"sim", code:"DRIVER_BUSY", message:"忽略失败"};
          if(payload.host!==host || payload.busid!=="7-3" || payload.port!==1 ||
            Object.keys(payload).sort().join(",")!=="busid,host,port") throw Error("wrong port");
          return window.recovery=[];
        case "REMOTE_LIST":
          if(payload.host!==host) throw Error("host");
          if(window.down)throw {detailId:"sim", code:"TRANSPORT_UNAVAILABLE",message:"连接中断"};
          return [{...device,state:"remote"}];
        case "CLAIM":
          if(payload.host!==host || payload.id!==device.id)throw Error("wrong target");
          window.ports = [{host,busid:device.busid,port:1}];
          return window.ports;
        case "PORT_LIST": return window.ports;
        /* 模拟主机、接入端和过滤驱动的不同状态，验证长列表和异常信息。 */
        case "DIAGNOSE": return [
          ["network","局域网","ok","检测到 1 个私网 IPv4 地址。"],
          ["host","本机设备","ok","已成功读取列表，共 2 项。"],
          ["client","接入端口","ok","已成功读取列表，共 0 项。"],
          ["access","当前权限","warn","当前为普通权限。"],
          ["usbipd","共享服务","ok","usbipd 正在运行。"],
          ["VBoxUSBMon","共享监控驱动","ok","VBoxUSBMon 正在运行。"],
          ["ude","虚拟 USB 驱动","warn","usbip2_ude 已登记，当前已停止。若功能异常，请重启后复查 usbip-win2。"],
          ["usbip2_filter","接入过滤驱动","warn","未找到 usbip2_filter。如需此功能，请安装或修复 usbip-win2。"]
        ].map(([id,label,state,detail])=>({id,label,state,detail}));
        default: throw Error("unexpected "+command);
        }
      }};
    });
    /** 可选截图仅包含虚构的受控数据，不会采集真实窗口。 */
    const snap = name=>process.env.PB_SCREENSHOTS ? page.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v2-"+name+".png")}) : undefined;
    /** 统计发出的 IPC 命令次数，核实没有自动再次写入。 */
    const count=command=>page.evaluate(c=>window.calls.filter(v=>v===c).length,command);
    const button=name=>page.getByRole("button",{name,exact:true});
    const nav=i=>page.locator(".nav-item").nth(i).click();
    /* 模拟本机手柄被拔出，另一只手柄保留。 */
    await page.goto("http://portbridge.test/");
    await page.locator(".live-row").first().click();
    assert.equal(await page.locator(".pbr-app-version").first().innerText(),"v0.3.0");
    await snap("share");
    await page.evaluate(()=>window.devices.shift());
    await page.locator(".pbv2-sync-info").waitFor();
    assert.equal(await page.locator('.live-row[aria-pressed=true]').count(),0);
    /* 在第一次扫描返回前重新进入接入页，不能撞锁或触发第二次探测。 */
    await nav(1);
    await page.waitForFunction(()=>window.scanning===true);
    await nav(3);
    await nav(1);
    await page.waitForFunction(()=>!window.scanning);
    if (await count("DISCOVER_HOSTS")!==1) {
      findings.push("repeated discovery");
      if (await page.locator(".pbv2-alert").count()) await button("重新扫描").click();
    }
    await page.locator(".pbv2-host-row").waitFor();
    assert.equal(await count("REMOTE_LIST"),0);
    await snap("connect");
    await page.locator(".pbv2-host-row").getByText("版本不同").waitFor();
    if(!/仍可.*查找.*接入/.test(await page.locator(".pbv2-host-row").innerText())) findings.push("unclear version advisory in discovery");
    await page.locator(".pbv2-host-row").click();
    await page.getByText("版本不同").waitFor();
    if(!/仍可.*查找.*接入/.test(await page.locator(".pbr-peer-diff").innerText())) findings.push("unclear version advisory after lookup");
    await page.locator(".live-row").first().click();
    await page.evaluate(()=>window.down=true);
    await page.locator(".pbv2-sync-stale").waitFor();
    assert.equal(await page.locator(".live-row").count(),0);
    await page.evaluate(()=>window.down=false);
    await page.locator(".live-row").first().waitFor();
    assert.equal(await page.locator('.live-row[aria-pressed=true]').count(),0);
    console.log("PASS plug-out, discovery does not import, offline, recovery");
    await page.locator(".live-row").first().click();
    /* 确认框必须暂停刷新。手动确认后只发送一次接入。 */
    await button("接入到本机").click();
    await snap("confirm");
    const reads=await count("REMOTE_LIST");
    await page.waitForTimeout(5200);
    assert.equal(await count("REMOTE_LIST"),reads);
    assert.equal(await count("CLAIM"),0);
    await page.locator("dialog .btn-primary").click();
    await button("断开连接").waitFor();
    await page.evaluate(()=>{
      window.recovery=[{...window.ports[0], state:"changed"}];
      window.ports=[];
    });
    await page.getByText("当前尚未接入远程设备").waitFor();
    await page.locator(".pbr-recovery-state-changed").waitFor();
    if(!(await page.locator(".pbr-recovery-row").innerText()).includes("XBOX 360 手柄")) findings.push("missing recovery name");
    if(await button("前往接入远程设备").evaluate(b=>b.classList.contains("btn-primary"))) findings.push("competing primary action");
    await snap("recovery");
    /* 恢复操作显眼，身份变化时旧名称仅作参考，来源地址和接口仍可核对。 */
    assert.match(await page.locator(".pbr-recovery-history").innerText(),/上次接入.*仅作参考/);
    assert.equal(await page.locator(".pbr-recovery-actions .pbr-btn-primary").innerText(),"重新查找");
    await page.getByRole("button",{name:/重新查找 192/}).click();
    await page.locator(".live-row").first().waitFor();
    assert.equal(await page.locator('.live-row[aria-pressed=true]').count(),0);
    await page.getByRole("button",{name:/忽略 192/}).click();
    await page.locator(".pbr-recovery-row").waitFor({state:"detached"});
    assert.equal(await count("DISMISS_RECOVERY"),1);
    assert.equal(await count("CLAIM"),1);
    assert.equal(await count("RELEASE"),0);
    await nav(2);
    await button("前往接入远程设备").waitFor();
    assert(await button("前往接入远程设备").evaluate(b=>b.classList.contains("btn-primary")));
    await nav(1);
    /* 设置本地别名并重新加载，检查不会持久化原始标识。 */
    await button("设置 支持 Windows 的 XBOX 360 手柄（接口 7-3）别名").click();
    await page.locator(".pbv2-rename-form input").fill("左手柄");
    await button("保存").click();
    await page.locator(".pbv2-recent-name").getByText("左手柄").or(page.getByText("左手柄",{exact:true})).first().waitFor();
    await snap("history");
    const stored=await page.evaluate(()=>JSON.stringify(localStorage));
    assert(!stored.includes("opaque-id") && stored.includes("左手柄"));
    await page.reload();
    await page.locator(".live-row").first().waitFor();
    await nav(1);
    await page.locator(".pbv2-host-row").waitFor();
    await page.locator(".pbv2-recent-pick").click();
    await page.locator(".live-row").getByText("左手柄").waitFor();
    assert.equal(await count("CLAIM"),0);
    assert.equal(await page.locator('.live-row[aria-pressed=true]').count(),0);
    console.log("PASS confirm only once, polling suspended, disconnect, persisted alias; no replay");
    await nav(3);
    /* 仅读取模拟的诊断报告，并验证小窗口中仍可操作。 */
    if(!/驱动.*服务/.test(await page.locator(".pbv2-diag-panel .pbv2-sub").innerText())) findings.push("missing driver explanation");
    await button("一键诊断").click();
    await page.getByText("当前为普通权限。").waitFor();
    assert.equal(await page.locator(".pbv2-diag-row").count(),8);
    assert.equal(await page.locator(".pbv2-diag-row").filter({hasText:/usbip2_ude|usbip2_filter/}).getByText("待处理").count(),2);
    await snap("diagnose");
    /* 同一来源的另一接口没有本地记录，不能借用上一台设备的历史名称。 */
    await page.evaluate(()=>window.recovery=[
      {host:"192.168.88.21",busid:"7-3",port:1,state:"ready"},
      {host:"192.168.88.21",busid:"7-4",port:2,state:"offline"}
    ]);
    await nav(2);
    await page.locator(".pbr-recovery-state-offline").waitFor();
    const rows=page.locator(".pbr-recovery-row");
    if(!(await rows.first().innerText()).includes("左手柄")) findings.push("missing recovery alias");
    assert(!(await rows.last().innerText()).includes("左手柄"));
    await snap("alias");
    await page.setViewportSize({width:390,height:844});
    await page.waitForTimeout(250);
    assert(await page.evaluate(()=>Array.from(document.querySelectorAll(".pbr-recovery, .pbr-recovery-row"))
      .every(row=>row.scrollWidth<=row.clientWidth+1)));
    await snap("alias-narrow");
    await page.setViewportSize({width:1220,height:760});
    await page.evaluate(()=>window.recovery=[]);
    await nav(1);
    await page.locator(".pbv2-host-row").waitFor();
    for(const [width,height] of [[900,620],[390,844]]){
      await page.setViewportSize({width,height});
      await page.waitForTimeout(300);
      await snap(String(width));
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector(".quickstart-flow").scrollWidth<=document.querySelector(".quickstart-flow").clientWidth+1));
    }
    await page.locator(".topbar-right button").first().click();
    /* 深色主题的文字有过渡效果，等颜色稳定后再验证与截取窄屏结果。 */
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark" &&
      getComputedStyle(document.querySelector(".pbv2-host-name")).color === "rgb(245, 245, 247)");
    await snap("dark");
    await nav(3);
    await button("一键诊断").click();
    await page.getByText(/未找到 usbip2_filter/).waitFor();
    await page.getByText(/未找到 usbip2_filter/).scrollIntoViewIfNeeded();
    await snap("diagnose-dark");
    await nav(1);
    await page.locator(".pbv2-host-row").waitFor();
    await page.locator(".pbv2-recent-row .pbv2-btn-danger-link").click();
    assert.equal(await page.locator(".pbv2-recent-row").count(),0);
    /* 删除最后一条来源记录后，旧历史不能恢复显示。查找失败不能继续显示已连接的来源。 */
    if(await page.locator(".recent-host-chip").count()) findings.push("address resurrected");
    await page.evaluate(()=>window.down=true);
    await page.locator(".pbv2-host-row").click();
    await page.locator(".error-banner").waitFor();
    if((await page.locator(".quickstart-summary").innerText()).includes("192.168.88.21")) findings.push("failed host as source");
    await page.evaluate(()=>{window.down=false;window.legacy=true;});
    await button("立即刷新").click();
    await page.locator(".live-row").first().waitFor();
    await page.getByText("未提供版本").waitFor();
    assert.equal(await page.locator(".pbr-peer-diff").count(),0);
    await snap("unknown");
    /* 汇总四项验收结果，单项失败也能看到其余问题。 */
    assert.equal(await count("CLAIM"),0);
    assert.deepEqual(findings,[]);
    /* 会话失效时不能保留可操作的旧提示，忽略失败也不能被立即擦除。 */
    await page.evaluate(()=>{
      window.recovery=[{host:"192.168.88.21",busid:"7-3",port:1,state:"ready"}];
      window.dismissFailed=true;
    });
    await page.getByRole("button",{name:/忽略 192/}).click();
    await page.waitForTimeout(250);
    await snap("recovery-dark");
    const failedVisible=await page.getByText(/未能忽略/).isVisible();
    await page.evaluate(()=>window.lostAgent=true);
    await nav(3);
    await page.locator(".error-banner").waitFor();
    assert.deepEqual([failedVisible,await page.locator(".pbr-recovery-row").count()],[true,0]);
    console.log("PASS diagnosis, narrow viewport, history removal, page switch and retry");
    assert.deepEqual(errors,[]);

    /* =====================================================================
     * 0.4.0 Windows 安全共享独立无头回归（不影响上方 0.3.0 兼容验证）
     * 覆盖待处理横幅、旧版升级提示、B 端配对与审批等待、A 端三子视图、guarded=false 与窄屏深色
     * ===================================================================== */
    const secPage = await browser.newPage({viewport:{width:1220,height:760}});
    const secErrors = [];
    secPage.setDefaultTimeout(8500);
    secPage.on("pageerror", e => { secErrors.push(e.message); console.log(e.message); });
    await secPage.route("**/*", route => {
      const {hostname,pathname} = new URL(route.request().url());
      if (hostname!=="portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({path:path.join(__dirname,"../dist",pathname==="/" ? "index.html" : pathname)});
    });
    await secPage.addInitScript(() => {
      const hostV4 = "192.168.88.51";
      const hostLegacy = "192.168.88.52";
      const padShared = {id:"dev-pad-1", busid:"7-3", vidPid:"045e:028e", name:"XBOX 360 手柄", allowed:true, forced:false, state:"shared", client:null};
      const diskAvail = {id:"dev-disk-9", busid:"2-1", vidPid:"0781:5581", name:"SanDisk USB 大容量存储", allowed:true, forced:false, state:"available", client:null};
      window.v4Calls = [];
      window.v4Paired = false;
      window.v4ApprovalGranted = false;
      window.v4PeerVersion = "0.4.2";
      const initNow = Date.now();
      window.v4State = {
        fingerprint: "AABBCCDD11223344EEFF001122334455",
        guarded: true,
        listening: true,
        paused: false,
        autostart: false,
        peers: [{peer:"peer-win-b-00112233", host:"192.168.88.42", policies:{"dev-pad-1":"ask"}}],
        pairing: ["192.168.88.49"],
        pairingExpiresAtMs: {"192.168.88.49": initNow + 118_000},
        codeHost: null,
        codeExpiresAtMs: null,
        pending: [{peer:"peer-win-b-00112233", host:"192.168.88.42", id:"dev-disk-9", busid:"2-1", name:"SanDisk USB 大容量存储", expiresAtMs: initNow + 115_000}],
        active: [{peer:"peer-win-b-00112233", host:"192.168.88.42", id:"dev-pad-1", busid:"7-3", name:"XBOX 360 手柄"}],
        /* 按后端实际行为新到旧排列，action 已为中文 */
        events: [
          {time:1735000120, action:"已断开加密连接", host:"192.168.88.42", busid:"7-3"},
          {time:1735000000, action:"已配对", host:"192.168.88.42", busid:""}
        ]
      };
      window.__TAURI_INTERNALS__ = {invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected:true, protocolVersion:1, appVersion:"0.4.2", resident:true, trayActive:true,
            platform:"WINDOWS", addresses:["192.168.88.12"], hostTool:true, clientTool:true, endpoint:"stdio://usbbridge-agent"
          };
        }
        const {command, payload} = args;
        window.v4Calls.push({command, payload});
        switch (command) {
          case "DEVICE_LIST": return [padShared, diskAvail];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS":
            return [
              {name:"旧版共享机", host:hostLegacy, appVersion:"0.3.1"},
              {name:"新版共享机", host:hostV4, appVersion:"0.4.2"}
            ];
          case "PEER_VERSION":
            return payload.host === hostLegacy ? "0.3.1" : window.v4PeerVersion;
          case "REMOTE_LIST":
            if (payload.host === hostLegacy) {
              throw {detailId:"sec-old", code:"TRANSPORT_UNAVAILABLE", retryable:false, message:"对端协议不兼容"};
            }
            if (window.v4DeniedRemote) {
              throw {detailId:"sec-deny", code:"PERMISSION_DENIED", retryable:false, message:"共享电脑已拒绝此设备的访问。"};
            }
            if (payload.host === hostV4 && !window.v4Paired) {
              throw {detailId:"sec-pair", code:"PAIR_REQUIRED", retryable:false, message:"PAIR_REQUIRED: 尚未配对"};
            }
            return [{...diskAvail, state:"remote"}, {...padShared, state:"remote"}];
          case "CLAIM":
            if (window.v4ClaimMode === "expired") {
              throw {detailId:"sec-exp", code:"DEVICE_GONE", retryable:false, message:"APPROVAL_EXPIRED: 申请已超时"};
            }
            if (window.v4ClaimMode === "ticket_cancel" || window.v4ClaimMode === "ticket_approve" || window.v4ClaimMode === "ticket_deny") {
              window.v4CheckCount = 0;
              window.v4ActiveTicket = (window.v4ClaimMode === "ticket_cancel" ? "a" : window.v4ClaimMode === "ticket_approve" ? "b" : "c").repeat(64);
              return {ticket: window.v4ActiveTicket};
            }
            if (!window.v4ApprovalGranted) {
              throw {detailId:"sec-appr", code:"APPROVAL_REQUIRED", retryable:true, message:"APPROVAL_REQUIRED: 等待授权"};
            }
            return [{host:hostV4, busid:diskAvail.busid, port:1}];
          case "CHECK_APPROVAL":
            if (payload.host !== hostV4 || payload.id !== diskAvail.id || payload.ticket !== window.v4ActiveTicket) {
              throw Error("wrong approval check payload");
            }
            window.v4CheckCount = (window.v4CheckCount || 0) + 1;
            if (window.v4ClaimMode === "ticket_deny") {
              throw {detailId:"sec-chk-deny", code:"PERMISSION_DENIED", retryable:false, message:"共享电脑已拒绝此设备的访问。"};
            }
            if (window.v4ClaimMode === "ticket_approve" && window.v4CheckCount >= 2) {
              return "approved";
            }
            return "waiting";
          case "RESUME_CLAIM":
            if (payload.host !== hostV4 || payload.id !== diskAvail.id || payload.ticket !== window.v4ActiveTicket) {
              throw Error("wrong resume claim payload");
            }
            return [{host:hostV4, busid:diskAvail.busid, port:1}];
          case "CANCEL_CLAIM":
            if (payload.host !== hostV4 || payload.id !== diskAvail.id || payload.ticket !== window.v4ActiveTicket) {
              throw Error("wrong cancel claim payload");
            }
            return true;
          case "SECURITY_STATUS":
            return JSON.parse(JSON.stringify(window.v4State));
          case "PAIR_REQUEST":
            if (payload.host !== hostV4) throw Error("wrong pair request host");
            return true;
          case "PAIR_OPEN":
            /* 对齐后端 0.4.2：PAIR_OPEN 后从 pairing 移除该来源，返回绝对 expiresAtMs */
            window.v4State.pairing = window.v4State.pairing.filter(h => h !== payload.host);
            window.v4State.codeHost = payload.host;
            window.v4State.codeExpiresAtMs = Date.now() + 118_000;
            return {code:"482910", expiresIn:120, expiresAtMs: window.v4State.codeExpiresAtMs};
          case "PAIR_CANCEL":
            window.v4State.pairing = window.v4State.pairing.filter(h => h !== payload.host);
            if (window.v4State.codeHost === payload.host) {
              window.v4State.codeHost = null;
              window.v4State.codeExpiresAtMs = null;
            }
            return true;
          case "PAIR_CONNECT":
            if (payload.host !== hostV4 || payload.code !== "482910") throw Error("wrong pair code");
            window.v4Paired = true;
            return true;
          case "SET_POLICY":
            if (payload.policy === "once") {
              window.v4State.pending = window.v4State.pending.filter(p => p.id !== payload.id);
              window.v4State.events.unshift({time:1735000240, action:"已允许仅本次接入", host:"192.168.88.42", busid:"2-1"});
            }
            return true;
          case "REVOKE_PEER":
            if (window.v4FailRevoke) {
              throw {detailId:"sec-rev-fail", code:"DRIVER_BUSY", retryable:true, message:"撤销失败：正在清理会话"};
            }
            return true;
          case "END_SESSION":
            if (window.v4FailEnd) {
              throw {detailId:"sec-end-fail", code:"DRIVER_BUSY", retryable:true, message:"断开失败：会话忙"};
            }
            return true;
          case "PAUSE_SHARING":
            window.v4State.paused = Boolean(payload.paused);
            if (window.v4State.paused) {
              window.v4State.codeHost = null;
              window.v4State.codeExpiresAtMs = null;
            }
            return true;
          case "SET_AUTOSTART":
            window.v4State.autostart = Boolean(payload.enabled);
            return true;
          default:
            throw Error("unexpected v4 command " + command);
        }
      }};
    });
    const snapV4 = async name => {
      if (!process.env.PB_SCREENSHOTS) return;
      await secPage.waitForTimeout(220);
      await secPage.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v4-"+name+".png"), fullPage:true});
    };
    const countV4 = cmd => secPage.evaluate(c => window.v4Calls.filter(v => v.command === c).length, cmd);
    const btnV4 = name => secPage.getByRole("button", {name, exact:true});

    await secPage.goto("http://portbridge.test/");
    await secPage.locator(".pbs-attention-bar").waitFor();
    assert.match(await secPage.locator(".pbs-attention-bar").innerText(), /1 个配对申请.*1 个设备接入审批/);
    assert.doesNotMatch(await secPage.locator(".pbs-attention-bar").innerText(), /60\s*秒/);
    assert.equal(await secPage.locator(".nav-item").nth(3).innerText().then(t => t.includes("安全管理")), true);
    await snapV4("attention");

    /* B 端：旧版提示升级不误说仍可查找和接入，新版触发 PAIR_REQUIRED 后主动申请并输入 6 位码 */
    await secPage.locator(".nav-item").nth(1).click();
    await secPage.locator(".pbv2-host-row").first().waitFor();
    const legacyText = await secPage.locator(".pbv2-host-row").filter({hasText:"旧版共享机"}).innerText();
    assert.match(legacyText, /升级/);
    assert.doesNotMatch(legacyText, /仍可查找和接入/);
    await snapV4("connect-legacy");

    await secPage.locator(".pbv2-host-row").filter({hasText:"旧版共享机"}).click();
    await secPage.getByText("对方版本不支持 0.4 安全共享").waitFor();
    assert.equal(await secPage.locator(".error-banner").count(), 0);
    await btnV4("更换电脑").click();
    await secPage.locator(".pbv2-host-row").filter({hasText:"新版共享机"}).click();
    await secPage.locator(".pbs-pair-panel").waitFor();
    await btnV4("申请配对").click();
    await secPage.locator(".pbs-code-input").waitFor();
    await secPage.locator(".pbs-notice-text").waitFor();
    assert.match(await secPage.locator(".pbs-notice-text").innerText(), /已向 192\.168\.88\.51 发送配对申请/);
    assert.equal(await countV4("PAIR_REQUEST"), 1);
    await snapV4("pair-b");

    await secPage.locator(".pbs-code-input").fill("482910");
    await btnV4("验证并配对").click();
    await secPage.locator(".live-row").first().waitFor();
    assert.equal(await countV4("PAIR_CONNECT"), 1);
    assert.equal(await countV4("REMOTE_LIST"), 3);
    assert.equal(await secPage.evaluate(() => JSON.stringify(localStorage).includes("482910")), false);

    /* 首次 CLAIM 返回旧版 APPROVAL_REQUIRED：保留原设备列表与选择，不挂载发现或历史，不强制重扫 */
    await secPage.evaluate(() => { window.v4PeerVersion = "0.4.0"; });
    await btnV4("更换电脑").click();
    await secPage.locator(".pbv2-host-row").filter({hasText:"新版共享机"}).click();
    await secPage.locator(".live-row").first().waitFor();
    await secPage.locator(".live-row").first().click();
    await btnV4("接入到本机").click();
    const confirmText = await secPage.locator("dialog").innerText();
    assert.match(confirmText, /加密隧道/);
    assert.doesNotMatch(confirmText, /未加密/);
    await secPage.locator("dialog .btn-primary").click();
    await secPage.getByText("等待对方同意接入（旧版主机）").first().waitFor();
    assert.match(await secPage.locator(".pbs-pair-panel").innerText(), /无需重新扫描.*0\.4\.1/);
    assert.equal(await secPage.locator('.live-row[aria-pressed="true"]').count(), 1);
    assert.equal(await secPage.locator(".pbv2-host-row").count(), 0);
    assert.equal(await secPage.locator(".pbv2-recent-list").count(), 0);
    assert.equal(await btnV4("接入到本机").isDisabled(), false);
    assert.equal(await btnV4("更换电脑").count(), 1);
    assert.equal(await secPage.locator(".pbs-pair-panel").getByRole("button", {name:"更换电脑"}).count(), 0);
    assert.equal(await secPage.locator(".pbs-pair-panel").getByRole("button", {name:"查看安全管理"}).count(), 0);
    await secPage.waitForTimeout(2500);
    assert.equal(await countV4("CLAIM"), 1);
    await snapV4("approval-wait");

    /* 切换回 0.4.2 对端并重新进入列表，使两端版本截图严格对应 0.4.2 */
    await secPage.evaluate(() => { window.v4ClaimMode = "ticket_cancel"; window.v4PeerVersion = "0.4.2"; });
    await btnV4("更换电脑").click();
    await secPage.locator(".pbv2-host-row").filter({hasText:"新版共享机"}).click();
    await secPage.locator(".live-row").first().waitFor();
    assert.match(await secPage.locator(".quickstart-flow").innerText(), /v0\.4\.2/);
    await secPage.locator(".live-row").first().click();
    await btnV4("接入到本机").click();
    await secPage.locator("dialog .btn-primary").click();
    await secPage.getByText(/对方（192\.168\.88\.51）在「安全管理」同意后会自动接入本机/).waitFor();
    assert.equal(await secPage.locator('.live-row[aria-pressed="true"]').count(), 1);
    assert.equal(await secPage.locator(".nav-item").nth(0).isDisabled(), true);
    assert.equal(await btnV4("刷新").isDisabled(), true);
    assert.equal(await secPage.locator(".pbs-attention-bar").getByRole("button", {name:"前往处理"}).isDisabled(), true);
    assert.match(await secPage.locator(".live-row").first().innerText(), /等待同意/);
    assert.match(await secPage.locator(".quickstart-summary").innerText(), /等待同意/);
    assert.equal(await secPage.locator(".quickstart-start").isDisabled(), true);
    assert.equal(
      await secPage.evaluate(() => {
        const t = "a".repeat(64);
        return document.body.innerText.includes(t) || JSON.stringify(localStorage).includes(t) || JSON.stringify(sessionStorage).includes(t);
      }),
      false
    );
    await snapV4("ticket-waiting");
    await secPage.waitForFunction(() => window.v4Calls.filter(v => v.command === "CHECK_APPROVAL").length >= 1);
    await btnV4("取消").click();
    await secPage.getByText(/已取消本次接入申请/).waitFor();
    assert.equal(await countV4("CANCEL_CLAIM"), 1);
    assert.equal(await countV4("RESUME_CLAIM"), 0);
    assert.equal(await secPage.locator('.live-row[aria-pressed="true"]').count(), 1);
    assert.equal(await secPage.locator(".nav-item").nth(0).isDisabled(), false);

    /* CHECK_APPROVAL 返回 PERMISSION_DENIED：保留列表与选择，不增 DISCOVER_HOSTS/REMOTE_LIST，不挂载发现或重新查找 */
    const discBeforeDeny = await countV4("DISCOVER_HOSTS");
    const remoteBeforeDeny = await countV4("REMOTE_LIST");
    await secPage.evaluate(() => { window.v4ClaimMode = "ticket_deny"; });
    await btnV4("接入到本机").click();
    await secPage.locator("dialog .btn-primary").click();
    await secPage.getByText("对方已拒绝访问").waitFor();
    assert.doesNotMatch(await secPage.locator(".pbs-pair-panel").innerText(), /管理员/);
    assert.equal(await countV4("RESUME_CLAIM"), 0);
    assert.equal(await countV4("DISCOVER_HOSTS"), discBeforeDeny);
    assert.equal(await countV4("REMOTE_LIST"), remoteBeforeDeny);
    assert.equal(await secPage.locator(".pbv2-host-row").count(), 0);
    assert.equal(await secPage.locator(".pbv2-recent-list").count(), 0);
    assert.equal(await secPage.locator(".pbs-pair-panel").getByRole("button", {name:"重新查找"}).count(), 0);
    assert.equal(await btnV4("更换电脑").count(), 1);
    assert.equal(await secPage.locator('.live-row[aria-pressed="true"]').count(), 1);

    /* CLAIM 直接返回 APPROVAL_EXPIRED：同样保留列表、不挂载发现与重新查找 */
    await secPage.evaluate(() => { window.v4ClaimMode = "expired"; });
    await btnV4("接入到本机").click();
    await secPage.locator("dialog .btn-primary").click();
    await secPage.getByText("授权等待已超时").waitFor();
    assert.equal(await countV4("DISCOVER_HOSTS"), discBeforeDeny);
    assert.equal(await countV4("REMOTE_LIST"), remoteBeforeDeny);
    assert.equal(await secPage.locator(".pbv2-host-row").count(), 0);
    assert.equal(await secPage.locator(".pbs-pair-panel").getByRole("button", {name:"重新查找"}).count(), 0);
    assert.equal(await btnV4("更换电脑").count(), 1);
    assert.equal(await secPage.locator('.live-row[aria-pressed="true"]').count(), 1);

    /* 切换选中其他设备应清除上一台设备的错误和提示，再切回首台继续 ticket_approve */
    await secPage.locator(".live-row").nth(1).click();
    assert.equal(await secPage.getByText("授权等待已超时").count(), 0);
    await secPage.locator(".live-row").first().click();

    /* CHECK_APPROVAL 返回 waiting -> approved：仅一次 RESUME_CLAIM 并真实回读端口跳转已接入设备 */
    await secPage.evaluate(() => { window.v4ClaimMode = "ticket_approve"; });
    await btnV4("接入到本机").click();
    await secPage.locator("dialog .btn-primary").click();
    await btnV4("断开连接").waitFor();
    assert.equal(await countV4("RESUME_CLAIM"), 1);
    assert.equal(await countV4("CLAIM"), 5);

    /* 远端查找 PERMISSION_DENIED 应显示拒绝访问而非误导提权 */
    await secPage.locator(".nav-item").nth(1).click();
    await secPage.locator(".pbv2-host-row").filter({hasText:"新版共享机"}).waitFor();
    await secPage.evaluate(() => { window.v4DeniedRemote = true; });
    await secPage.locator(".pbv2-host-row").filter({hasText:"新版共享机"}).click();
    await secPage.getByText("对方已拒绝访问").waitFor();
    assert.doesNotMatch(await secPage.locator(".pbs-pair-panel").innerText(), /管理员/);
    await secPage.evaluate(() => { window.v4DeniedRemote = false; window.v4ClaimMode = ""; });

    /* A 端：进入安全管理处理配对（临时 6 位码 + 绝对时间倒计时跨 3s 轮询与切页不重置） */
    await secPage.locator(".pbs-attention-bar").getByRole("button", {name:"前往处理"}).click();
    await secPage.locator(".pbs-section-urgent").waitFor();
    await btnV4("同意并显示配对码").click();
    await secPage.locator(".pbs-temp-code-value").waitFor();
    assert.equal(await secPage.locator(".pbs-temp-code-value").innerText(), "482910");
    assert.equal(await secPage.locator(".notice-success").count(), 0);
    const parseSec = (text) => Number((text.match(/剩余\s*(\d+)\s*秒/) || [])[1] || -1);
    const codeSecStart = parseSec(await secPage.locator(".pbs-row-title-line").first().innerText());
    assert.equal(((await secPage.locator(".pbs-row").first().innerText()).match(/剩余\s*\d+\s*秒/g) || []).length, 1);
    assert(codeSecStart > 100);
    assert.equal(
      await secPage.evaluate(() => JSON.stringify(localStorage).includes("482910") || JSON.stringify(sessionStorage).includes("482910")),
      false
    );
    assert.match(await secPage.locator(".pbs-section-urgent").innerText(), /卸载卷/);
    assert.match(await secPage.locator(".pbs-section-urgent").innerText(), /自动继续本次接入/);
    assert.match(await secPage.locator(".pbs-section-urgent").innerText(), /旧版.*手动重试/);
    assert.match(await secPage.locator(".pbs-policy-id").first().innerText(), /接口 7-3/);
    await snapV4("security-peers");
    if (process.env.PB_SCREENSHOTS) {
      await secPage.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v42-temp-code.png"), fullPage:true});
    }
    const statusPollsBefore = await countV4("SECURITY_STATUS");
    /* 切到连接记录再切回可信电脑并跨过 3 秒轮询周期，验证倒计时真实递减且不重置 */
    await btnV4("连接记录").click();
    await secPage.waitForTimeout(3600);
    await secPage.getByRole("button", {name:/^可信电脑/}).click();
    const statusPollsAfter = await countV4("SECURITY_STATUS");
    assert(statusPollsAfter > statusPollsBefore);
    const codeSecAfter = parseSec(await secPage.locator(".pbs-row-title-line").first().innerText());
    assert(codeSecAfter > 0 && codeSecAfter < codeSecStart, `code countdown did not decrease: ${codeSecStart} -> ${codeSecAfter}`);

    /* 后端返回 codeHost=null（如配对完成/三次输错/重启）时轮询后必须自动擦除失效码 */
    await secPage.evaluate(() => { window.v4State.codeHost = null; window.v4State.codeExpiresAtMs = null; });
    await btnV4("刷新安全状态").click();
    await secPage.locator(".pbs-temp-code-box").waitFor({state:"detached"});

    /* 0.4.2 仅 USB 接入审批场景：不出现临时配对码与 120 秒文案，独立展示审批与批准后 60s 倒计时 */
    await secPage.evaluate(() => {
      const now = Date.now();
      window.v4State.pairing = [];
      window.v4State.pairingExpiresAtMs = {};
      window.v4State.codeHost = null;
      window.v4State.codeExpiresAtMs = null;
      window.v4State.pending = [{
        peer:"peer-win-b-00112233", host:"192.168.88.42", id:"dev-disk-9", busid:"2-1",
        name:"SanDisk USB 大容量存储", expiresAtMs: now + 96_000
      }];
      window.v4State.peers = [{
        peer:"peer-win-b-00112233", host:"192.168.88.42",
        policies:{"dev-pad-1":"once"},
        onceExpiresAtMs:{"dev-pad-1": now + 54_000}
      }];
    });
    await btnV4("刷新安全状态").click();
    await secPage.locator(".pbs-countdown").first().waitFor();
    const onlyApprovalText = await secPage.locator(".pbs-stack").innerText();
    assert.doesNotMatch(onlyApprovalText, /临时配对码/);
    assert.doesNotMatch(onlyApprovalText, /120\s*秒/);
    const apprSec1 = parseSec(await secPage.locator(".pbs-section-urgent").innerText());
    const onceSec1 = parseSec(await secPage.locator(".pbs-policy-controls").innerText());
    assert(apprSec1 > 80 && onceSec1 > 40);
    await snapV4("only-approval");
    if (process.env.PB_SCREENSHOTS) {
      await secPage.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v42-only-approval.png"), fullPage:true});
    }
    const pollsBeforeAppr = await countV4("SECURITY_STATUS");
    await secPage.waitForTimeout(3600);
    assert((await countV4("SECURITY_STATUS")) > pollsBeforeAppr);
    const apprSec2 = parseSec(await secPage.locator(".pbs-section-urgent").innerText());
    const onceSec2 = parseSec(await secPage.locator(".pbs-policy-controls").innerText());
    assert(apprSec2 < apprSec1 && onceSec2 < onceSec1, `approval/once did not decrease: ${apprSec1}->${apprSec2}, ${onceSec1}->${onceSec2}`);

    /* 过期项禁用操作且待办红标归零 */
    await secPage.evaluate(() => {
      const past = Date.now() - 2_000;
      window.v4State.pending[0].expiresAtMs = past;
      window.v4State.pairing = ["192.168.88.49"];
      window.v4State.pairingExpiresAtMs = {"192.168.88.49": past};
    });
    await btnV4("刷新安全状态").click();
    assert.equal(await secPage.locator(".nav-item .pbs-nav-badge-alert").count(), 0);
    assert.equal(await btnV4("仅本次").isDisabled(), true);
    assert.equal(await btnV4("同意并显示配对码").isDisabled(), true);

    /* 恢复待处理申请与审批以继续后续回归 */
    await secPage.evaluate(() => {
      const now = Date.now();
      window.v4State.pairing = ["192.168.88.49"];
      window.v4State.pairingExpiresAtMs = {"192.168.88.49": now + 115_000};
      window.v4State.pending = [{
        peer:"peer-win-b-00112233", host:"192.168.88.42", id:"dev-disk-9", busid:"2-1",
        name:"SanDisk USB 大容量存储", expiresAtMs: now + 115_000
      }];
      window.v4State.peers = [{
        peer:"peer-win-b-00112233", host:"192.168.88.42",
        policies:{"dev-pad-1":"ask"}
      }];
      window.v4State.codeHost = null;
      window.v4State.codeExpiresAtMs = null;
    });
    await btnV4("刷新安全状态").click();
    await secPage.locator(".pbs-section-urgent").getByText("192.168.88.49").waitFor();

    await btnV4("仅本次").click();
    await secPage.waitForFunction(() => window.v4Calls.some(v => v.command === "SET_POLICY" && v.payload.policy === "once"));

    /* 拒绝配对 */
    await btnV4("拒绝").first().click();
    await secPage.locator(".pbs-section-urgent").waitFor({state:"detached"});

    /* 撤销信任与断开连接失败时不得弹出绿色成功提示 */
    await secPage.evaluate(() => { window.v4FailRevoke = true; window.v4FailEnd = true; });
    await btnV4("撤销信任").click();
    await secPage.locator("dialog .btn-danger").click();
    await secPage.getByText(/撤销失败/).waitFor();
    assert.equal(await secPage.locator(".notice-success").count(), 0);
    await btnV4("断开").click();
    await secPage.locator("dialog .btn-danger").click();
    await secPage.getByText(/断开失败/).waitFor();
    assert.equal(await secPage.locator(".notice-success").count(), 0);

    /* 连接记录子视图：按后端新到旧直接展示，最新记录在第一行 */
    await btnV4("连接记录").click();
    await secPage.locator(".pbs-event-row").first().waitFor();
    const firstEvent = await secPage.locator(".pbs-event-row").first().innerText();
    assert.match(firstEvent, /已允许仅本次接入/);
    const eventsText = await secPage.locator(".pbs-section").innerText();
    assert.match(eventsText, /已配对/);
    assert.match(eventsText, /已断开加密连接/);
    await snapV4("security-events");

    /* 设置子视图：验证 guarded=false、暂停结束会话但不撤销系统绑定、退出结束隧道及自启开关 */
    await secPage.evaluate(() => { window.v4State.guarded = false; });
    await btnV4("设置").click();
    await btnV4("刷新安全状态").click();
    await secPage.getByText(/端口隔离未就绪，不能新建本机共享/).waitFor();
    const settingsText = await secPage.locator(".pbs-stack").innerText();
    assert.match(settingsText, /会结束当前加密会话/);
    assert.match(settingsText, /不会撤销已有系统绑定/);
    assert.match(settingsText, /退出会结束加密隧道/);
    await secPage.locator(".pbs-switch-input").click();
    await secPage.waitForFunction(() => window.v4Calls.some(v => v.command === "SET_AUTOSTART" && v.payload.enabled === true));
    await secPage.locator(".pbs-setting-row").first().getByRole("button", {name:"暂停安全共享"}).click();
    await secPage.waitForFunction(() => window.v4Calls.some(v => v.command === "PAUSE_SHARING" && v.payload.paused === true));
    await snapV4("security-settings");

    /* 运行状态页：验证 0.4.0 托盘退出结束加密隧道与 1–5 快捷键文案 */
    await secPage.locator(".nav-item").nth(4).click();
    const statusText = await secPage.locator(".quickstart-page").innerText();
    assert.match(statusText, /退出会结束加密隧道/);
    assert.match(statusText, /1–5/);
    assert.doesNotMatch(statusText, /已有 USB 连接会保留/);

    /* guarded=false 返回共享页：禁止新建共享，仍可停止已有共享 */
    await secPage.locator(".nav-item").nth(0).click();
    await secPage.getByText(/端口隔离未就绪，不能新建本机共享/).waitFor();
    await secPage.locator(".live-row").filter({hasText:"SanDisk USB 大容量存储"}).click();
    assert.equal(await btnV4("开始共享").isDisabled(), true);
    await secPage.locator(".live-row").filter({hasText:"XBOX 360 手柄"}).click();
    assert.equal(await btnV4("停止共享").isDisabled(), false);
    await snapV4("share-guarded");

    /* 900×620 桌面小窗与 390×844 窄屏（保留简称导航与待处理红标）及深色主题 */
    await secPage.evaluate(() => { window.v4State.pairing = ["192.168.88.49"]; });
    await secPage.locator(".nav-item").nth(3).click();
    await secPage.getByRole("button", {name:/^可信电脑/}).click();
    await secPage.setViewportSize({width:900, height:620});
    await secPage.waitForTimeout(250);
    assert(await secPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await snapV4("900");

    await secPage.setViewportSize({width:390, height:844});
    await secPage.waitForTimeout(250);
    assert(await secPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert(await secPage.locator(".nav-item .pbs-nav-badge-alert").isVisible());
    await snapV4("390");

    await secPage.setViewportSize({width:1220, height:760});
    await secPage.locator(".topbar-right button").first().click();
    await secPage.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await secPage.waitForTimeout(250);
    await snapV4("security-dark");
    assert.deepEqual(secErrors, []);
    await secPage.close();
    console.log("PASS v0.4 security headless flow, pairing, approval, events, guarded=false, narrow & dark");

    /* =====================================================================
     * 0.4.3「已接入设备」本页快捷重新接入无头回归（独立受控页面）
     * 覆盖：手动断开保留、切页与刷新不丢、刷新失败恢复、普通串口一次直连无弹窗、
     * 高风险存储保留确认框、多台共存、不计入徽标、失败保留其他设备与快捷项、
     * 原地等待批准/取消/完成、移除快捷项以及 900/390/深色布局。
     * ===================================================================== */
    const recPage = await browser.newPage({viewport:{width:1220,height:760}});
    const recErrors = [];
    recPage.setDefaultTimeout(8500);
    recPage.on("pageerror", e => { recErrors.push(e.message); console.log(e.message); });
    await recPage.route("**/*", route => {
      const {hostname,pathname} = new URL(route.request().url());
      if (hostname!=="portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({path:path.join(__dirname,"../dist",pathname==="/" ? "index.html" : pathname)});
    });
    await recPage.addInitScript(() => {
      const host = "192.168.88.51";
      const serial = {
        id:"1".repeat(64), busid:"7-2", vidPid:"1a86:55d3",
        name:"USB-Enhanced-SERIAL CH343", allowed:true, forced:false, state:"remote", client:null
      };
      const disk = {
        id:"2".repeat(64), busid:"2-1", vidPid:"0781:5581",
        name:"SanDisk USB 大容量存储", allowed:true, forced:false, state:"remote", client:null
      };
      window.recCalls = [];
      window.recPorts = [];
      window.recPortErr = false;
      window.recClaimMode = "ok";
      window.recCheckCount = 0;
      window.recTicket = "";
      window.recNextPort = 1;
      /* B 只发起接入请求，A 的待审批项和授权策略不能出现在 B 的本机快照中。 */
      window.recSecurity = {
        fingerprint: "AABBCCDD11223344EEFF001122334455",
        guarded: true,
        listening: true,
        paused: false,
        autostart: false,
        peers: [{peer:"peer-win-a", host, policies:{}}],
        pairing: [],
        pairingExpiresAtMs: {},
        codeHost: null,
        codeExpiresAtMs: null,
        pending: [],
        active: [],
        events: []
      };
      window.__TAURI_INTERNALS__ = {invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected:true, protocolVersion:1, appVersion:"0.4.3", resident:true, trayActive:true,
            platform:"WINDOWS", addresses:["192.168.88.12"], hostTool:true, clientTool:true, endpoint:"stdio://usbbridge-agent"
          };
        }
        const {command, payload} = args;
        window.recCalls.push({command, payload});
        switch (command) {
          case "DEVICE_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "SECURITY_STATUS": return JSON.parse(JSON.stringify(window.recSecurity));
          case "DISCOVER_HOSTS": return [{name:"工位共享电脑", host, appVersion:"0.4.3"}];
          case "PEER_VERSION": return "0.4.3";
          case "REMOTE_LIST": return [serial, disk];
          case "PORT_LIST":
            if (window.recPortErr) {
              throw {detailId:"rec-port-err", code:"TRANSPORT_UNAVAILABLE", retryable:true, message:"读取已接入端口失败"};
            }
            return JSON.parse(JSON.stringify(window.recPorts));
          case "CLAIM": {
            const dev = payload.id === serial.id ? serial : payload.id === disk.id ? disk : null;
            if (!dev || payload.host !== host) throw Error("unexpected claim target");
            if (window.recClaimMode === "legacy") {
              throw {detailId:"rec-old", code:"APPROVAL_REQUIRED", retryable:true, message:"等待共享端批准"};
            }
            /* 本机等待控制器使用 DEVICE_GONE 承载审批过期，不能误导为物理设备已更换。 */
            if (window.recClaimMode === "expired") {
              throw {detailId:"approval-timeout", code:"DEVICE_GONE", retryable:false, message:"APPROVAL_EXPIRED: 等待对方同意已超过 120 秒。"};
            }
            if (window.recClaimMode === "gone") {
              throw {detailId:"rec-gone", code:"DEVICE_GONE", retryable:false, message:"设备或申请已变化，请刷新后重试。"};
            }
            if (window.recClaimMode === "unpaired") {
              throw {detailId:"rec-pair", code:"PAIR_REQUIRED", retryable:false, message:"请先完成配对"};
            }
            if (window.recClaimMode === "deny") {
              throw {detailId:"rec-deny", code:"PERMISSION_DENIED", retryable:false, message:"共享电脑已拒绝此设备的访问。"};
            }
            if (window.recClaimMode === "ticket_cancel" || window.recClaimMode === "ticket_approve") {
              window.recCheckCount = 0;
              window.recTicket = (window.recClaimMode === "ticket_cancel" ? "d" : "e").repeat(64);
              return {ticket: window.recTicket};
            }
            const assignedPort = window.recNextPort++;
            window.recPorts.push({host, busid:dev.busid, port:assignedPort});
            return JSON.parse(JSON.stringify(window.recPorts));
          }
          case "CHECK_APPROVAL": {
            window.recCheckCount += 1;
            if (payload.ticket !== window.recTicket) throw Error("wrong ticket");
            if (window.recClaimMode === "ticket_approve" && window.recCheckCount >= 2) {
              return "approved";
            }
            return "waiting";
          }
          case "RESUME_CLAIM": {
            const dev = payload.id === serial.id ? serial : disk;
            if (payload.ticket !== window.recTicket) throw Error("wrong resume ticket");
            const assignedPort = window.recNextPort++;
            window.recPorts.push({host, busid:dev.busid, port:assignedPort});
            return JSON.parse(JSON.stringify(window.recPorts));
          }
          case "CANCEL_CLAIM": {
            if (payload.ticket !== window.recTicket) throw Error("wrong cancel ticket");
            return true;
          }
          case "RELEASE": {
            const idx = window.recPorts.findIndex(
              p => p.host === payload.host && p.busid === payload.busid && p.port === payload.port
            );
            if (idx < 0) throw Error("missing release target");
            window.recPorts.splice(idx, 1);
            return JSON.parse(JSON.stringify(window.recPorts));
          }
          default:
            throw Error("unexpected rec command " + command);
        }
      }};
    });
    const snapRec = async name => {
      if (!process.env.PB_SCREENSHOTS) return;
      await recPage.waitForTimeout(220);
      await recPage.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v43-"+name+".png"), fullPage:true});
    };
    const countRec = cmd => recPage.evaluate(c => window.recCalls.filter(v => v.command === c).length, cmd);
    const btnRec = name => recPage.getByRole("button", {name, exact:true});

    /* 先从接入页接入普通串口与高风险存储两台设备 */
    await recPage.goto("http://portbridge.test/");
    await recPage.locator(".nav-item").nth(1).click();
    await recPage.locator(".pbv2-host-row").waitFor();
    await recPage.locator(".pbv2-host-row").click();
    await recPage.locator(".live-row").filter({hasText:"CH343"}).click();
    await btnRec("接入到本机").click();
    await recPage.locator("dialog .btn-primary").click();
    await recPage.getByText(/192\.168\.88\.51 · 7-2/).waitFor();

    await recPage.locator(".nav-item").nth(1).click();
    await recPage.locator(".pbv2-host-row").waitFor();
    await recPage.locator(".pbv2-host-row").click();
    await recPage.locator(".live-row").filter({hasText:"SanDisk"}).click();
    await btnRec("接入到本机").click();
    await recPage.locator("dialog .btn-primary").click();
    await recPage.getByText(/192\.168\.88\.51 · 2-1/).waitFor();
    assert.equal(await recPage.locator(".nav-item").nth(2).locator(".nav-badge").innerText(), "2");

    /* 手动断开串口，确认同页出现快捷项且已接入徽标降为 1 */
    await recPage.locator(".policy-row").filter({hasText:"7-2"}).getByRole("button", {name:"断开连接", exact:true}).click();
    await recPage.locator("dialog .btn-danger").click();
    await recPage.locator(".reconnect-list-section").waitFor();
    assert.equal(await recPage.locator(".nav-item").nth(2).locator(".nav-badge").innerText(), "1");
    assert.match(await recPage.locator(".reconnect-list-section").innerText(), /USB-Enhanced-SERIAL CH343/);
    assert.match(await recPage.locator(".reconnect-list-section").innerText(), /192\.168\.88\.51/);
    assert.match(await recPage.locator(".reconnect-list-section").innerText(), /7-2/);

    /* 再手动断开存储，多台快捷项共存、不计入徽标且不退化为大块空态 */
    await recPage.locator(".policy-row").filter({hasText:"2-1"}).getByRole("button", {name:"断开连接", exact:true}).click();
    await recPage.locator("dialog .btn-danger").click();
    await recPage.waitForFunction(() => document.querySelectorAll(".reconnect-list-section .policy-row").length === 2);
    assert.equal(await recPage.locator(".nav-item").nth(2).locator(".nav-badge").count(), 0);
    assert.equal(await btnRec("前往接入远程设备").evaluate(b => b.classList.contains("btn-secondary")), true);
    await snapRec("disconnected");

    /* 切页再切回与刷新均保留快捷项；刷新失败后恢复仍保留 */
    await recPage.locator(".nav-item").nth(0).click();
    await recPage.locator(".nav-item").nth(2).click();
    await recPage.waitForFunction(() => document.querySelectorAll(".reconnect-list-section .policy-row").length === 2);
    await btnRec("刷新").click();
    await recPage.waitForFunction(() => document.querySelectorAll(".reconnect-list-section .policy-row").length === 2);
    await recPage.evaluate(() => { window.recPortErr = true; });
    await btnRec("刷新").click();
    await recPage.locator(".error-banner").waitFor();
    await recPage.evaluate(() => { window.recPortErr = false; });
    await btnRec("立即刷新").click();
    await recPage.waitForFunction(() => document.querySelectorAll(".reconnect-list-section .policy-row").length === 2);

    /* 切页和刷新不能发出接入请求。旧共享端与失效设备必须提示当前页真实可用的操作。 */
    assert.equal(await countRec("CLAIM"), 2);
    const searchesBeforeReconnect = await countRec("REMOTE_LIST");
    const reconnectSerial = recPage.locator(".reconnect-list-section .policy-row").filter({hasText:"7-2"})
      .getByRole("button", {name:"重新接入", exact:true});
    const hints = [];
    for (const [mode, detailId] of [["legacy", "rec-old"], ["gone", "rec-gone"], ["expired", "approval-timeout"]]) {
      await recPage.evaluate(value => { window.recClaimMode = value; }, mode);
      await reconnectSerial.click();
      const banner = recPage.locator(".error-banner").filter({hasText:detailId});
      hints.push(await banner.innerText());
    }
    assert.deepEqual([hints[0].includes("重新接入"), hints[1].includes("接入远程设备")], [true, true], hints.join("\n"));
    assert.match(hints[2], /授权等待已超时/);
    assert.doesNotMatch(hints[2], /重新查找设备/);
    assert.equal(await countRec("CLAIM"), 5);

    /* 普通串口一次点击发出原目标的 CLAIM，成功后以新端口回读为准。 */
    await recPage.evaluate(() => { window.recClaimMode = "ok"; window.recNextPort = 8; });
    const claimsBeforeSerial = await countRec("CLAIM");
    await reconnectSerial.click();
    assert.equal(await recPage.locator("dialog").count(), 0);
    await recPage.getByText(/192\.168\.88\.51 · 7-2/).waitFor();
    assert.equal(await countRec("CLAIM"), claimsBeforeSerial + 1);
    assert.equal(await countRec("REMOTE_LIST"), searchesBeforeReconnect);
    assert.match(await recPage.locator(".policy-row").filter({hasText:"192.168.88.51 · 7-2"}).innerText(), /虚拟端口 8/);
    assert.equal(await recPage.locator(".nav-item").nth(2).locator(".nav-badge").innerText(), "1");
    assert.equal(await recPage.locator(".reconnect-list-section .policy-row").count(), 1);

    /* 高风险存储设备保留风险确认框，取消则不发 CLAIM */
    const claimsBeforeDisk = await countRec("CLAIM");
    await recPage.locator(".reconnect-list-section .policy-row").filter({hasText:"2-1"}).getByRole("button", {name:"重新接入", exact:true}).click();
    await recPage.locator("dialog").waitFor();
    assert.match(await recPage.locator("dialog").innerText(), /卸载卷/);
    await recPage.locator("dialog").getByRole("button", {name:"取消", exact:true}).click();
    assert.equal(await countRec("CLAIM"), claimsBeforeDisk);

    /* 拒绝场景：失败保留已接入串口与其他快捷项，无自动重试 */
    await recPage.evaluate(() => { window.recClaimMode = "deny"; });
    await recPage.locator(".reconnect-list-section .policy-row").filter({hasText:"2-1"}).getByRole("button", {name:"重新接入", exact:true}).click();
    await recPage.locator("dialog .btn-primary").click();
    await recPage.getByText(/对方已拒绝访问|拒绝此设备/).first().waitFor();
    assert.equal(await countRec("CLAIM"), claimsBeforeDisk + 1);
    assert.equal(await recPage.locator(".policy-row").filter({hasText:"192.168.88.51 · 7-2"}).count(), 1);
    assert.equal(await recPage.locator(".reconnect-list-section .policy-row").filter({hasText:"2-1"}).count(), 1);
    await recPage.waitForTimeout(2200);
    assert.equal(await countRec("CLAIM"), claimsBeforeDisk + 1);
    await snapRec("error-kept");

    /* A 端改回需批准：原地等待、锁定导航与刷新、取消发 CANCEL_CLAIM 且保留快捷项 */
    await recPage.evaluate(() => { window.recClaimMode = "ticket_cancel"; });
    await recPage.locator(".reconnect-list-section .policy-row").filter({hasText:"2-1"}).getByRole("button", {name:"重新接入", exact:true}).click();
    await recPage.locator("dialog .btn-primary").click();
    await recPage.locator(".pbs-pair-panel").waitFor();
    const waitInList = await recPage.locator(".reconnect-list-section .pbs-pair-panel").count();
    const waitingCopy = await recPage.locator(".pbs-pair-panel").innerText();
    assert.equal(await recPage.locator(".nav-item").nth(0).isDisabled(), true);
    assert.equal(await btnRec("刷新").isDisabled(), true);
    assert.equal(await recPage.evaluate(() => document.body.innerText.includes("d".repeat(64))), false);
    await recPage.waitForFunction(() => window.recCalls.filter(v => v.command === "CHECK_APPROVAL").length >= 1);
    /* 确认剩余时间实际减少，等待提示不能只显示初始的 120 秒。 */
    await recPage.waitForFunction(() => {
      const text = document.querySelector(".reconnect-list-section .pbs-pair-panel")?.innerText;
      const seconds = Number(text?.match(/剩余 (\d+) 秒/)?.[1]);
      return seconds > 0 && seconds < 120;
    });
    await snapRec("waiting");
    await btnRec("取消").click();
    await recPage.getByText(/已取消/).waitFor();
    assert.equal(await countRec("CANCEL_CLAIM"), 1);
    assert.equal(await countRec("RESUME_CLAIM"), 0);
    assert.equal(await recPage.locator(".reconnect-list-section .policy-row").filter({hasText:"2-1"}).count(), 1);

    /* 原地等待至批准：单次 RESUME_CLAIM 完成后留在已接入设备页且快捷项清空 */
    await recPage.evaluate(() => { window.recClaimMode = "ticket_approve"; });
    await recPage.locator(".reconnect-list-section .policy-row").filter({hasText:"2-1"}).getByRole("button", {name:"重新接入", exact:true}).click();
    await recPage.locator("dialog .btn-primary").click();
    await recPage.getByText(/192\.168\.88\.51 · 2-1/).waitFor();
    assert.equal(await countRec("RESUME_CLAIM"), 1);
    assert.equal(await recPage.locator(".nav-item").nth(2).locator(".nav-badge").innerText(), "2");
    assert.equal(await recPage.locator(".reconnect-list-section").count(), 0);

    /* 断开串口后验证 900/390/深色无横向溢出，并移除快捷项恢复空态 */
    await recPage.locator(".policy-row").filter({hasText:"7-2"}).getByRole("button", {name:"断开连接", exact:true}).click();
    await recPage.locator("dialog .btn-danger").click();
    await recPage.locator(".reconnect-list-section").waitFor();
    for (const [width, height] of [[900, 620], [390, 844]]) {
      await recPage.setViewportSize({width, height});
      await recPage.waitForTimeout(220);
      assert(await recPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await snapRec(String(width));
    }
    await recPage.setViewportSize({width:1220, height:760});
    await recPage.locator(".topbar-right button").first().click();
    await recPage.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await snapRec("dark");

    /* 移除失败的快捷项后，旧错误不能继续阻塞本机端口刷新。 */
    await recPage.evaluate(() => { window.recClaimMode = "unpaired"; });
    await reconnectSerial.click();
    await recPage.locator(".error-banner").filter({hasText:"rec-pair"}).waitFor();
    const searchAgain = btnRec("重新查找设备");
    const canRecheck = await searchAgain.count();
    await recPage.locator(".reconnect-list-section .policy-row").filter({hasText:"7-2"}).getByRole("button", {name:"移除", exact:true}).click();
    assert.equal(await recPage.locator(".reconnect-list-section").count(), 0);
    assert.deepEqual({
      waitInList, countdown: /剩余.*\d+ 秒/.test(waitingCopy), canRecheck, errors: await recPage.locator(".error-banner").count()
    }, {waitInList:1, countdown:true, canRecheck:1, errors:0});

    /* 设备已变化时可主动定位原电脑，但绝不自动接入新的目标。 */
    await recPage.locator(".policy-row").filter({hasText:"2-1"}).getByRole("button", {name:"断开连接", exact:true}).click();
    await recPage.locator("dialog .btn-danger").click();
    await recPage.evaluate(() => { window.recClaimMode = "gone"; });
    await btnRec("重新接入").click();
    await recPage.locator("dialog .btn-primary").click();
    await searchAgain.waitFor();
    const beforeLookup = await countRec("CLAIM");
    await searchAgain.click();
    await recPage.locator(".live-row").filter({hasText:"SanDisk"}).waitFor();
    assert.equal(await countRec("CLAIM"), beforeLookup);
    assert.equal(await countRec("REMOTE_LIST"), searchesBeforeReconnect + 1);
    assert.deepEqual(recErrors, []);
    await recPage.close();
    console.log("PASS v0.4.3 same-page reconnect, risk confirm, failure preservation, inline wait & removal");
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
