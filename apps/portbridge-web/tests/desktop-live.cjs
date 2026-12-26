/**
 * 使用生产静态资源和受控的 IPC 响应复现双机交互，禁止访问真实网络和写入硬件。
 * 私网地址、设备标识和审批数据均为测试样本，生成文档截图时也不读现场数据。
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
    /* 使用真实生产分包打开许可页。外网已被拦截，查看全文不应依赖网络或设备。 */
    await page.locator(".live-row").first().waitFor();
    const about = button("关于 LendUSB");
    assert.equal(await about.count(), 1, "缺少关于入口");
    await about.click();
    const licenses = page.getByRole("dialog", { name: /关于 LendUSB/ });
    await licenses.getByText(/MIT License/).first().waitFor();
    /* 模态阅读时全局数字键与刷新不能触发设备查找或切走当前页面。 */
    const initialListCalls = await count("DEVICE_LIST");
    await page.keyboard.press("2");
    assert.equal(await page.locator(".page-title").innerText(), "共享本机设备");
    await page.keyboard.press("F5");
    assert.equal(await count("DEVICE_LIST"), initialListCalls);
    assert.equal(await licenses.isVisible(), true);
    await licenses.getByRole("button", {name:/第三方组件/}).click();
    const search = licenses.getByRole("searchbox");
    await search.fill("nothing-matches-this");
    await licenses.getByText("没有匹配的组件").waitFor();
    await search.fill("mpl-2.0");
    assert.equal(await licenses.locator("summary").count(), 4);
    await licenses.locator("summary").filter({hasText:"selectors"}).click();
    /* 浏览器先设置 open，再异步发送 toggle，等待正文挂载后核对实际内容。 */
    await licenses.locator("details[open] pre").first().waitFor();
    assert.match(await licenses.locator("details[open]").innerText(), /selectors\/0\.41\.0\/download/);
    assert.match(await licenses.locator("details[open] pre").first().innerText(), /Mozilla Public License/);
    /* 同名许可不能替代具体版权行，同时验证原厂组件与内嵌加载器的交付说明。 */
    for (const [name, expected] of [["libudev-zero", /2020-2021 illiliti/], ["WebView2Loader", /Antlr3.Runtime/]]) {
      await search.fill(name);
      await licenses.locator("summary").filter({hasText:name}).click();
      const details = licenses.locator("details[open]");
      await details.locator("pre").first().waitFor();
      assert.match(await details.innerText(), expected);
      assert.equal((await details.innerText()).includes("按需联网获取"), name === "libudev-zero");
      /* 离线版随附的安装项和应用链接的加载器应分别说明。 */
      assert.equal((await details.innerText()).includes("离线完整版内置"), name === "libudev-zero");
    }
    await page.keyboard.press("Escape");
    await licenses.waitFor({state:"hidden"});
    assert.equal(await about.evaluate(el=>document.activeElement===el),true);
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
          case "DEVICE_LIST": return window.v4PadAbsent ? [diskAvail] : [padShared, diskAvail];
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
            } else {
              /* 与 Agent 一致，恢复每次询问时删除持久规则，不返回显式 ask。 */
              const peer = window.v4State.peers.find(p => p.peer === payload.peer);
              if (!peer || payload.id !== padShared.id) throw Error("unexpected policy target");
              if (payload.policy === "ask") delete peer.policies[payload.id];
              else peer.policies[payload.id] = payload.policy;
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

    /* 新配对的电脑没有显式规则。授权只影响所选电脑与设备，改回默认后仍可编辑。 */
    await secPage.evaluate(() => {
      window.v4State.peers.push({ peer: "peer-new", host: "192.168.88.12", policies: {} });
    });
    await btnV4("刷新安全状态").click();
    const trusted = secPage.getByRole("region", { name: "已信任电脑" });
    const newRule = trusted.getByRole("combobox", { name: /192\.168\.88\.12 .*接口 7-3/ });
    const existingRule = trusted.getByRole("combobox", { name: /192\.168\.88\.42 / });
    assert.equal(await newRule.inputValue(), "ask");
    assert.equal(await trusted.getByRole("combobox").count(), 2);
    const beforePolicy = await countV4("SET_POLICY");
    await newRule.selectOption("always");
    await secPage.waitForFunction(() => window.v4State.peers[1].policies["dev-pad-1"] === "always");
    await btnV4("刷新安全状态").click();
    assert.equal(await newRule.inputValue(), "always");
    assert.equal(await existingRule.inputValue(), "ask");
    await snapV4("trusted-policies");
    await newRule.selectOption("ask");
    await secPage.waitForFunction(() => !("dev-pad-1" in window.v4State.peers[1].policies));
    await btnV4("刷新安全状态").click();
    assert.equal(await newRule.inputValue(), "ask");
    assert.deepEqual(
      await secPage.evaluate(() => window.v4Calls.filter(v => v.command === "SET_POLICY").slice(-2).map(v => v.payload)),
      ["always", "ask"].map(policy => ({ peer: "peer-new", id: "dev-pad-1", policy }))
    );
    assert.equal(await countV4("SET_POLICY"), beforePolicy + 2);

    /* 手动刷新应同时读取本机设备，拔出后不再提供新授权，重新共享后恢复选择框。 */
    await secPage.evaluate(() => { window.v4PadAbsent = true; });
    await btnV4("刷新安全状态").click();
    await trusted.getByText(/请先在「共享本机设备」中开始共享/).waitFor();
    assert.equal(await newRule.count(), 0);
    await secPage.evaluate(() => { window.v4PadAbsent = false; window.v4State.peers.pop(); });
    await btnV4("刷新安全状态").click();
    await existingRule.waitFor();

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

    /* =====================================================================
     * 0.5.0 Windows 设备收藏、实时传输监控、断网自动恢复开关、诊断报告导出与托盘事件
     * 独立受控页面，完整模拟 @tauri-apps/api/event 监听回调与注销。
     * ===================================================================== */
    const v5Page = await browser.newPage({viewport:{width:1220,height:760}});
    const v5Errors = [];
    v5Page.setDefaultTimeout(8500);
    v5Page.on("pageerror", e => { v5Errors.push(e.message); console.log(e.message); });
    await v5Page.route("**/*", route => {
      const {hostname,pathname} = new URL(route.request().url());
      if (hostname!=="portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({path:path.join(__dirname,"../dist",pathname==="/" ? "index.html" : pathname)});
    });
    await v5Page.addInitScript(() => {
      const host = "192.168.88.61";
      const serial = {
        id:"3".repeat(64), busid:"7-2", vidPid:"1a86:55d3",
        name:"USB-Enhanced-SERIAL CH343", allowed:true, forced:false, state:"remote", client:null
      };
      const disk = {
        id:"4".repeat(64), busid:"2-1", vidPid:"0781:5581",
        name:"SanDisk USB 大容量存储", allowed:true, forced:false, state:"remote", client:null
      };
      const keySerial = "a".repeat(64);
      const keyDisk = "b".repeat(64);
      let cbSeq = 1;
      const callbacks = new Map();
      const listeners = new Map();
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener: (event, eventId) => {
          const list = listeners.get(event) || [];
          listeners.set(event, list.filter(item => item.eventId !== eventId));
        }
      };
      window.__emitTrayDevice = (payload) => {
        const list = listeners.get("portbridge-device") || [];
        for (const item of list) {
          const cb = callbacks.get(item.handlerId);
          if (cb) cb({event:"portbridge-device", id:item.eventId, payload});
        }
      };
      window.__v5ListenerCount = () => (listeners.get("portbridge-device") || []).length;
      window.v5Calls = [];
      window.v5Ports = [{host, busid:serial.busid, port:1}];
      window.v5NextPort = 2;
      window.v5Favorites = [];
      window.v5ResolveMode = "ok";
      window.v5ClaimMode = "ok";
      window.v5ReportErr = false;
      window.v5NoClientTool = false;
      window.v5CheckCount = 0;
      window.v5Ticket = "";
      window.v5Sessions = [{
        key:keySerial, host, busid:serial.busid, port:1, name:serial.name, vidPid:serial.vidPid,
        elapsedMs:185_000, upBytes:4096, downBytes:1_572_864, upBps:1536, downBps:262_144,
        rttUs:1450, usbP95Us:null, interruptions:1, encrypted:true, autoEligible:true
      }];
      window.v5Security = {
        fingerprint:"AABBCCDD11223344EEFF001122334455",
        guarded:true, listening:true, paused:false, autostart:false,
        peers:[{peer:"peer-win-a", host, policies:{[serial.id]:"always", [disk.id]:"always"}}],
        pairing:[], pairingExpiresAtMs:{}, codeHost:null, codeExpiresAtMs:null,
        pending:[], active:[], events:[]
      };
      const syncStates = () => {
        window.v5Favorites = window.v5Favorites.map(fav => {
          const live = window.v5Sessions.find(s => s.key === fav.key);
          return {...fav, state: live ? "connected" : fav.autoEligible ? "saved" : "manual"};
        });
      };
      window.__TAURI_INTERNALS__ = {
        transformCallback: (fn) => {
          const id = cbSeq++;
          callbacks.set(id, fn);
          return id;
        },
        invoke: async (cmd, args) => {
          if (cmd === "plugin:event|listen") {
            const eventId = cbSeq++;
            const list = listeners.get(args.event) || [];
            list.push({eventId, handlerId:args.handler});
            listeners.set(args.event, list);
            return eventId;
          }
          if (cmd === "plugin:event|unlisten") return null;
          if (cmd === "agent_ipc_status") {
            return {
              connected:true, protocolVersion:1, appVersion:"0.5.0", resident:true, trayActive:true,
              platform:"WINDOWS", addresses:["192.168.88.12"], hostTool:true, clientTool:!window.v5NoClientTool, endpoint:"stdio://usbbridge-agent"
            };
          }
          const {command, payload} = args;
          window.v5Calls.push({command, payload});
          switch (command) {
            case "DEVICE_LIST": return [];
            case "RECOVERY_LIST": return [];
            case "SECURITY_STATUS": return JSON.parse(JSON.stringify(window.v5Security));
            case "DISCOVER_HOSTS": return [{name:"工位共享电脑", host, appVersion:"0.5.0"}];
            case "PEER_VERSION": return "0.5.0";
            case "REMOTE_LIST": return [serial, disk];
            case "PORT_LIST": return JSON.parse(JSON.stringify(window.v5Ports));
            case "DEVICE_CENTER":
              syncStates();
              return JSON.parse(JSON.stringify({favorites:window.v5Favorites, sessions:window.v5Sessions}));
            case "FAVORITE_SET": {
              const {key, enabled, autoRecover} = payload;
              if (!enabled) {
                window.v5Favorites = window.v5Favorites.filter(f => f.key !== key);
              } else {
                const exist = window.v5Favorites.find(f => f.key === key);
                const live = window.v5Sessions.find(s => s.key === key);
                const meta = live || (key === keyDisk ? {host, busid:disk.busid, name:disk.name, vidPid:disk.vidPid, autoEligible:false} : null);
                if (!exist && meta) {
                  window.v5Favorites.push({
                    key, host:meta.host, busid:meta.busid, name:meta.name, vidPid:meta.vidPid,
                    autoRecover:Boolean(autoRecover && meta.autoEligible), autoEligible:Boolean(meta.autoEligible),
                    state: live ? "connected" : meta.autoEligible ? "saved" : "manual"
                  });
                } else if (exist) {
                  exist.autoRecover = Boolean(autoRecover && exist.autoEligible);
                }
              }
              syncStates();
              return JSON.parse(JSON.stringify({favorites:window.v5Favorites, sessions:window.v5Sessions}));
            }
            case "FAVORITE_RESOLVE":
              if (window.v5ResolveMode === "gone") {
                throw {detailId:"v5-gone", code:"DEVICE_GONE", retryable:false, message:"原设备已拔出或身份已变更"};
              }
              if (payload.key === keyDisk) return {host, device:disk};
              if (payload.key === keySerial) return {host, device:serial};
              throw {detailId:"v5-miss", code:"DEVICE_GONE", retryable:false, message:"收藏不存在"};
            case "CLAIM": {
              const dev = payload.id === serial.id ? serial : disk;
              const key = payload.id === serial.id ? keySerial : keyDisk;
              if (window.v5ClaimMode === "ticket_approve") {
                window.v5CheckCount = 0;
                window.v5Ticket = "f".repeat(64);
                return {ticket:window.v5Ticket};
              }
              const port = window.v5NextPort++;
              window.v5Ports.push({host, busid:dev.busid, port});
              window.v5Sessions.push({
                key, host, busid:dev.busid, port, name:dev.name, vidPid:dev.vidPid,
                elapsedMs:5000, upBytes:128, downBytes:256, upBps:64, downBps:128,
                rttUs:980, usbP95Us:null, interruptions:0, encrypted:true, autoEligible:key === keySerial
              });
              syncStates();
              return JSON.parse(JSON.stringify(window.v5Ports));
            }
            case "CHECK_APPROVAL":
              window.v5CheckCount += 1;
              return window.v5CheckCount >= 2 ? "approved" : "waiting";
            case "RESUME_CLAIM": {
              const dev = payload.id === serial.id ? serial : disk;
              const key = payload.id === serial.id ? keySerial : keyDisk;
              const port = window.v5NextPort++;
              window.v5Ports.push({host, busid:dev.busid, port});
              window.v5Sessions.push({
                key, host, busid:dev.busid, port, name:dev.name, vidPid:dev.vidPid,
                elapsedMs:1000, upBytes:0, downBytes:0, upBps:0, downBps:0,
                rttUs:1100, usbP95Us:null, interruptions:0, encrypted:true, autoEligible:key === keySerial
              });
              syncStates();
              return JSON.parse(JSON.stringify(window.v5Ports));
            }
            case "CANCEL_CLAIM":
              return true;
            case "RELEASE": {
              const idx = window.v5Ports.findIndex(
                p => p.host === payload.host && p.busid === payload.busid && p.port === payload.port
              );
              if (idx < 0) throw Error("missing release");
              window.v5Ports.splice(idx, 1);
              window.v5Sessions = window.v5Sessions.filter(s => s.port !== payload.port);
              syncStates();
              return JSON.parse(JSON.stringify(window.v5Ports));
            }
            case "DIAGNOSE":
              return [
                {id:"network", label:"局域网", state:"ok", detail:"检测到 1 个私网 IPv4 地址。"},
                {id:"usbipd", label:"共享服务", state:"ok", detail:"usbipd 正在运行。"}
              ];
            case "EXPORT_DIAGNOSTICS":
              if (window.v5ReportErr) {
                throw {detailId:"v5-rep-err", code:"DRIVER_BUSY", retryable:true, message:"诊断导出繁忙，请稍后重试"};
              }
              return {filename:"LendUSB-diagnostics-20261225.json"};
            default:
              throw Error("unexpected v5 command " + command);
          }
        }
      };
    });
    const snapV5 = async name => {
      if (!process.env.PB_SCREENSHOTS) return;
      await v5Page.waitForTimeout(220);
      await v5Page.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v50-"+name+".png"), fullPage:true});
    };
    const countV5 = cmd => v5Page.evaluate(c => window.v5Calls.filter(v => v.command === c).length, cmd);
    const btnV5 = name => v5Page.getByRole("button", {name, exact:true});
    const topRefreshV5 = () => v5Page.locator("header").getByRole("button", {name:"刷新", exact:true});

    /* 进入已接入设备页，验证无 remembered 时显示 session.name 与展开详情 */
    await v5Page.goto("http://portbridge.test/");
    await v5Page.waitForFunction(() => window.__v5ListenerCount() === 1);
    await v5Page.locator(".nav-item").nth(2).click();
    await v5Page.locator(".pbc-telemetry-strip").waitFor();
    assert.match(await v5Page.locator(".pbc-port-row").first().innerText(), /USB-Enhanced-SERIAL CH343/);
    assert.match(await v5Page.locator(".pbc-telemetry-strip").innerText(), /1\.5 KB\/s/);
    assert.match(await v5Page.locator(".pbc-telemetry-strip").innerText(), /256\.0 KB\/s/);
    assert.match(await v5Page.locator(".pbc-telemetry-strip").innerText(), /加密/);
    assert.match(await v5Page.locator(".pbc-telemetry-strip").innerText(), /网络延迟低/);
    await snapV5("ports");
    await btnV5("详情").click();
    await v5Page.locator(".pbc-telemetry-detail").waitFor();
    const detailText = await v5Page.locator(".pbc-telemetry-detail").innerText();
    assert.match(detailText, /1\.5 ms/);
    assert.match(detailText, /USB P95/);
    assert.match(detailText, /未测/);
    assert.match(detailText, /TLS 加密/);
    await snapV5("detail");

    /* 收藏当前串口（默认 autoRecover=false），验证设备行「已收藏」为只读标签而非按钮 */
    await btnV5("收藏").click();
    await v5Page.locator(".pbc-favorites-section").waitFor();
    assert.equal(await v5Page.locator(".pbc-telemetry-strip button").filter({hasText:"已收藏"}).count(), 0);
    assert.equal(await v5Page.locator(".pbc-telemetry-strip .pbc-fav-tag").innerText(), "已收藏");
    const firstFavSave = await v5Page.evaluate(() => window.v5Calls.find(v => v.command === "FAVORITE_SET")?.payload);
    assert.deepEqual(firstFavSave, {key:"a".repeat(64), enabled:true, autoRecover:false});
    await v5Page.locator(".pbc-favorites-section .pbc-switch-input").first().click();
    await v5Page.waitForFunction(() =>
      window.v5Calls.some(v => v.command === "FAVORITE_SET" && v.payload.autoRecover === true)
    );

    /* 注入一台高风险且 autoEligible=false 的收藏，校验合并准确原因、只读提示且不重复显示不建议 */
    await v5Page.evaluate(() => {
      window.v5Favorites.push({
        key:"b".repeat(64), host:"192.168.88.61", busid:"2-1",
        name:"SanDisk USB 大容量存储", vidPid:"0781:5581",
        autoRecover:false, autoEligible:false, state:"manual"
      });
    });
    await btnV5("刷新").click();
    const diskFavRow = v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"SanDisk"});
    await diskFavRow.waitFor();
    assert.equal(await diskFavRow.locator(".pbc-switch-input").count(), 0);
    assert.match(await diskFavRow.innerText(), /仅支持手动接入/);
    assert.doesNotMatch(await diskFavRow.innerText(), /不建议开启断网自动恢复/);
    await snapV5("favorites");

    /* 手动断开串口，验证收藏行与 0.4.3 快捷项去重且支持 resolve -> CLAIM（审批票据原地等待） */
    await v5Page.locator(".pbc-port-row, .policy-row").filter({hasText:"7-2"}).first().getByRole("button", {name:"断开连接", exact:true}).click();
    await v5Page.locator("dialog .btn-danger").click();
    await v5Page.waitForFunction(() => window.v5Ports.length === 0);
    await v5Page.locator(".pbc-favorites-section").getByRole("button", {name:"接入", exact:true}).first().waitFor();
    assert.equal(await v5Page.locator(".reconnect-list-section").count(), 0);

    /* resolve 失败（DEVICE_GONE）不发送 CLAIM，保留列表且附「重新查找设备」入口 */
    const claimsBeforeGone = await countV5("CLAIM");
    await v5Page.evaluate(() => { window.v5ResolveMode = "gone"; });
    await v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"CH343"}).getByRole("button", {name:"接入", exact:true}).click();
    await v5Page.locator(".error-banner").waitFor();
    assert.equal(await v5Page.locator(".error-banner").getByRole("button", {name:"重新查找设备", exact:true}).count(), 1);
    assert.equal(await countV5("CLAIM"), claimsBeforeGone);

    /* 托盘触发普通串口 connect 也必须先弹出确认框，确认前及取消后不发送 CLAIM */
    await v5Page.evaluate(() => { window.v5ResolveMode = "ok"; window.v5ClaimMode = "ok"; });
    await v5Page.evaluate(() => window.__emitTrayDevice({key:"a".repeat(64), action:"connect"}));
    await v5Page.locator("dialog").waitFor();
    const serialTrayDialogText = await v5Page.locator("dialog").innerText();
    assert.match(serialTrayDialogText, /192\.168\.88\.61/);
    assert.match(serialTrayDialogText, /CH343/);
    assert.match(serialTrayDialogText, /7-2/);
    assert.equal(await countV5("CLAIM"), claimsBeforeGone);
    await v5Page.locator("dialog").getByRole("button", {name:"取消", exact:true}).click();
    assert.equal(await countV5("CLAIM"), claimsBeforeGone);

    /* 无 clientTool 时禁用收藏接入、展示「打开诊断」并保留移除可用；托盘同理拦截 */
    await v5Page.evaluate(() => { window.v5NoClientTool = true; });
    await btnV5("刷新").click();
    await v5Page.locator(".pbc-favorites-section").getByRole("button", {name:"打开诊断", exact:true}).waitFor();
    assert.equal(await diskFavRow.getByRole("button", {name:"接入", exact:true}).isDisabled(), true);
    assert.equal(await diskFavRow.getByRole("button", {name:"取消收藏", exact:true}).isDisabled(), false);
    const resolvesBeforeNoClientTray = await countV5("FAVORITE_RESOLVE");
    await v5Page.evaluate(() => window.__emitTrayDevice({key:"a".repeat(64), action:"connect"}));
    await v5Page.waitForTimeout(200);
    assert.equal(await countV5("FAVORITE_RESOLVE"), resolvesBeforeNoClientTray);
    await v5Page.evaluate(() => { window.v5NoClientTool = false; });
    await topRefreshV5().click();

    /* 移除报错的收藏项应清除该项残留错误（先模拟 CH343 resolve 失败再验证普通无自启移除或带确认移除） */
    await v5Page.evaluate(() => { window.v5ResolveMode = "gone"; });
    await v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"CH343"}).getByRole("button", {name:"接入", exact:true}).click();
    await v5Page.locator(".error-banner").waitFor();

    /* 已开启 autoRecover 的收藏取消收藏时必须确认并写明连带关闭、不主动断开 */
    await v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"CH343"}).getByRole("button", {name:"取消收藏", exact:true}).click();
    await v5Page.locator("dialog").waitFor();
    assert.match(await v5Page.locator("dialog").innerText(), /关闭.*自动恢复/);
    assert.match(await v5Page.locator("dialog").innerText(), /不会主动断开/);
    await v5Page.locator("dialog").getByRole("button", {name:"取消", exact:true}).click();
    assert.equal(await v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"CH343"}).count(), 1);
    /* 移除无自启的 SanDisk 前先触发其报错，移除后断言残留错误横幅消失 */
    await v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"SanDisk"}).getByRole("button", {name:"接入", exact:true}).click();
    await v5Page.locator(".error-banner").waitFor();
    await v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"SanDisk"}).getByRole("button", {name:"取消收藏", exact:true}).click();
    await v5Page.waitForFunction(() => document.querySelectorAll(".error-banner").length === 0);
    /* 恢复 SanDisk 收藏供后续托盘高风险接入测试使用 */
    await v5Page.evaluate(() => {
      window.v5Favorites.push({
        key:"b".repeat(64), host:"192.168.88.61", busid:"2-1",
        name:"SanDisk USB 大容量存储", vidPid:"0781:5581",
        autoRecover:false, autoEligible:false, state:"manual"
      });
    });
    await topRefreshV5().click();
    await v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"SanDisk"}).waitFor();

    /* resolve 成功 + ticket_approve 原地等待完成 */
    await v5Page.evaluate(() => { window.v5ResolveMode = "ok"; window.v5ClaimMode = "ticket_approve"; });
    await v5Page.locator(".pbc-favorites-section .policy-row").filter({hasText:"CH343"}).getByRole("button", {name:"接入", exact:true}).click();
    await v5Page.locator(".pbs-pair-panel").waitFor();
    await v5Page.waitForFunction(() => window.v5Ports.length === 1);
    assert.equal(await countV5("RESUME_CLAIM"), 1);

    /* 接入页验证收藏常用地址（点击仅查找不接入） */
    await v5Page.locator(".nav-item").nth(1).click();
    await v5Page.locator(".pbc-fav-hosts").waitFor();
    assert.match(await v5Page.locator(".pbc-fav-hosts").innerText(), /192\.168\.88\.61/);
    await snapV5("connect");
    const claimsBeforeHostPick = await countV5("CLAIM");
    await v5Page.locator(".pbc-fav-hosts button").first().click();
    await v5Page.locator(".live-row").first().waitFor();
    assert.equal(await countV5("CLAIM"), claimsBeforeHostPick);

    /* 未看端口页时从托盘触发 disconnect -> 切到端口页弹出断开确认；确认后托盘触发 connect -> 高风险弹出确认 */
    await v5Page.locator(".nav-item").nth(4).click();
    await v5Page.evaluate(() => window.__emitTrayDevice({key:"a".repeat(64), action:"disconnect"}));
    await v5Page.locator("dialog").waitFor();
    assert.match(await v5Page.locator("dialog").innerText(), /确认断开连接/);
    await v5Page.locator("dialog .btn-danger").click();
    await v5Page.waitForFunction(() => window.v5Ports.length === 0);

    /* 托盘触发高风险存储接入 -> 必须经过风险确认框 */
    await v5Page.evaluate(() => { window.v5ClaimMode = "ok"; });
    await v5Page.locator(".nav-item").nth(4).click();
    await v5Page.evaluate(() => window.__emitTrayDevice({key:"b".repeat(64), action:"connect"}));
    await v5Page.locator("dialog").waitFor();
    assert.match(await v5Page.locator("dialog").innerText(), /卸载卷/);
    /* 弹窗打开（繁忙）时再次发托盘事件应被禁止 */
    const resolvesDuringModal = await countV5("FAVORITE_RESOLVE");
    await v5Page.evaluate(() => window.__emitTrayDevice({key:"a".repeat(64), action:"connect"}));
    await v5Page.waitForTimeout(200);
    assert.equal(await countV5("FAVORITE_RESOLVE"), resolvesDuringModal);
    await v5Page.locator("dialog").getByRole("button", {name:"取消", exact:true}).click();

    /* 诊断页导出脱敏报告成功与失败提示（明确告知脱敏不含敏感数据） */
    await v5Page.locator(".nav-item").nth(4).click();
    await btnV5("导出脱敏报告").click();
    await v5Page.getByText(/LendUSB-diagnostics-20261225\.json/).waitFor();
    assert.match(await v5Page.locator(".pbc-report-notice").innerText(), /不含 IP.*设备名.*证书.*USB/);
    await snapV5("diagnose");
    await v5Page.evaluate(() => { window.v5ReportErr = true; });
    await btnV5("导出脱敏报告").click();
    await v5Page.getByText(/诊断导出繁忙/).waitFor();

    /* 900x620 / 390x844 / 深色布局截图（零横向溢出） */
    await v5Page.evaluate(() => {
      window.v5Ports = [{host:"192.168.88.61", busid:"7-2", port:1}];
      window.v5Sessions = [{
        key:"a".repeat(64), host:"192.168.88.61", busid:"7-2", port:1,
        name:"USB-Enhanced-SERIAL CH343", vidPid:"1a86:55d3",
        elapsedMs:185_000, upBytes:4096, downBytes:1_572_864, upBps:1536, downBps:262_144,
        rttUs:1450, usbP95Us:null, interruptions:1, encrypted:true, autoEligible:true
      }];
    });
    await v5Page.locator(".nav-item").nth(2).click();
    await v5Page.locator(".pbc-telemetry-strip").waitFor();
    for (const [width, height] of [[900, 620], [390, 844]]) {
      await v5Page.setViewportSize({width, height});
      await v5Page.waitForTimeout(220);
      assert(await v5Page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await snapV5(String(width));
    }
    await v5Page.setViewportSize({width:1220, height:760});
    await v5Page.locator(".topbar-right button").first().click();
    await v5Page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    if (await v5Page.locator(".pbc-telemetry-detail").count() === 0) {
      await btnV5("详情").click();
      await v5Page.locator(".pbc-telemetry-detail").waitFor();
    }
    await snapV5("dark");
    assert.deepEqual(v5Errors, []);
    await v5Page.close();
    console.log("PASS v0.5.0 device center, telemetry, favorites, auto-recover, report export & tray events");

    /* =====================================================================
     * 0.6.0 Linux 全能力（加密配对授权、虚拟端口 0、收藏监控、角色安装/修复）
     * 与跨平台发现行（平台图标/版本/架构/数字系统版本/旧 Linux 0.5 不兼容警示）
     * ===================================================================== */
    const v6LinuxPage = await browser.newPage({viewport:{width:1220,height:760}});
    const v6LinuxErrors = [];
    v6LinuxPage.setDefaultTimeout(8500);
    v6LinuxPage.on("pageerror", e => { v6LinuxErrors.push(e.message); console.log(e.message); });
    await v6LinuxPage.route("**/*", route => {
      const {hostname,pathname} = new URL(route.request().url());
      if (hostname!=="portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({path:path.join(__dirname,"../dist",pathname==="/" ? "index.html" : pathname)});
    });
    await v6LinuxPage.addInitScript(() => {
      const winHost = "192.168.88.70";
      const oldLinuxHost = "192.168.88.71";
      const newLinuxHost = "192.168.88.72";
      const macHost = "192.168.88.73";
      const legacyNoMeta = "192.168.88.74";
      window.v6LinuxCalls = [];
      window.v6HostReady = true;
      window.v6ClientReady = false;
      window.v6RoleMode = "deny";
      window.v6Ports = [{host:winHost, busid:"7-2", port:0}];
      window.v6Sessions = [{
        key:"a".repeat(64), host:winHost, busid:"7-2", port:0,
        name:"USB-Enhanced-SERIAL CH343", vidPid:"1a86:55d3",
        elapsedMs:64_000, upBytes:1024, downBytes:4096, upBps:512, downBps:2048,
        rttUs:2300, usbP95Us:null, interruptions:0, encrypted:true, autoEligible:true
      }];
      window.v6Favorites = [{
        key:"a".repeat(64), host:winHost, busid:"7-2",
        name:"USB-Enhanced-SERIAL CH343", vidPid:"1a86:55d3",
        autoRecover:false, autoEligible:true, state:"connected"
      }];
      window.__TAURI_INTERNALS__ = {invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected:true, protocolVersion:1, appVersion:"0.6.0",
            arch:"x86_64", osVersion:"24.04", secureAgent:true, sdkOnly:false, roleSetup:true,
            resident:true, trayActive:true, platform:"LINUX",
            addresses:["192.168.88.20"], hostTool:window.v6HostReady, clientTool:window.v6ClientReady,
            endpoint:"unix:///run/user/1000/portbridge.sock"
          };
        }
        const {command, payload} = args;
        window.v6LinuxCalls.push({command, payload});
        switch (command) {
          case "DEVICE_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "PORT_LIST": return JSON.parse(JSON.stringify(window.v6Ports));
          case "DEVICE_CENTER":
            return JSON.parse(JSON.stringify({favorites:window.v6Favorites, sessions:window.v6Sessions}));
          case "SECURITY_STATUS":
            return {
              fingerprint:"11223344AABBCCDD55667788EEFF0011",
              guarded:true, listening:true, paused:false, autostart:true,
              peers:[], pairing:[], pairingExpiresAtMs:{}, codeHost:null, codeExpiresAtMs:null,
              pending:[], active:[], events:[]
            };
          case "DISCOVER_HOSTS":
            return [
              {name:"Windows 工作站", host:winHost, appVersion:"0.6.0", platform:"WINDOWS", arch:"x86_64", osVersion:"11"},
              {name:"旧版 Linux 主机", host:oldLinuxHost, appVersion:"0.5.0", platform:"LINUX", arch:"x86_64", osVersion:"22.04"},
              {name:"Linux ARM 主机", host:newLinuxHost, appVersion:"0.6.0", platform:"LINUX", arch:"aarch64", osVersion:"24.04"},
              {name:"macOS 验证机", host:macHost, appVersion:"0.6.0", platform:"MACOS", arch:"aarch64", osVersion:"15.2"},
              {name:"无扩展字段节点", host:legacyNoMeta, appVersion:"0.6.0"}
            ];
          case "PEER_VERSION":
            return payload.host === oldLinuxHost ? "0.5.0" : "0.6.0";
          case "REMOTE_LIST":
            if (payload.host === oldLinuxHost) {
              throw {detailId:"v6-old-linux", code:"TRANSPORT_UNAVAILABLE", retryable:false, message:"旧版 Linux 不支持加密互通"};
            }
            return [];
          case "DIAGNOSE":
            return [
              {id:"host", label:"共享角色", state:window.v6HostReady ? "ok" : "warn", detail:window.v6HostReady ? "usbip-host 已就绪。" : "未配置共享角色。"},
              {id:"client", label:"接入角色", state:window.v6ClientReady ? "ok" : "warn", detail:window.v6ClientReady ? "vhci-hcd 已就绪。" : "未配置接入角色。"}
            ];
          case "CONFIGURE_ROLES":
            if (window.v6RoleMode === "deny") {
              throw {detailId:"v6-polkit-deny", code:"PERMISSION_DENIED", retryable:false, message:"用户取消授权"};
            }
            /* 对齐最终角色语义：所选即为配置后的最终角色，不再做只增不减合并 */
            window.v6HostReady = Boolean(payload.share);
            window.v6ClientReady = Boolean(payload.connect);
            return true;
          default:
            throw Error("unexpected v6 linux command " + command);
        }
      }};
    });
    const snapV6 = async name => {
      if (!process.env.PB_SCREENSHOTS) return;
      await v6LinuxPage.waitForTimeout(220);
      await v6LinuxPage.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v60-"+name+".png"), fullPage:true});
    };
    const btnV6 = name => v6LinuxPage.getByRole("button", {name, exact:true});

    await v6LinuxPage.goto("http://portbridge.test/");
    await v6LinuxPage.locator(".nav-item").nth(1).click();
    await v6LinuxPage.locator(".pbv2-host-row").first().waitFor();
    const discText = await v6LinuxPage.locator(".pbv2-host-list").innerText();
    assert.match(discText, /Windows · 11 · x86_64/);
    assert.match(discText, /Linux · 22\.04 · x86_64/);
    assert.match(discText, /Linux · 24\.04 · aarch64/);
    assert.match(discText, /macOS · 15\.2 · aarch64/);
    assert.match(discText, /旧版不兼容/);
    assert.equal((discText.match(/旧版不兼容/g) || []).length, 1);
    assert.doesNotMatch(discText, /已配对|已信任|undefined|null/);
    await snapV6("discovery");

    /* 点击旧版 Linux 0.5 必须明确提示不支持加密安全共享且需升级至 0.6.0，刷新与 F5 后不丢警示 */
    await v6LinuxPage.locator(".pbv2-host-row").filter({hasText:"旧版 Linux 主机"}).click();
    await v6LinuxPage.getByText(/对方 Linux 版本不支持加密安全共享/).waitFor();
    assert.match(await v6LinuxPage.locator(".pbs-pair-panel").innerText(), /0\.6\.0/);
    await v6LinuxPage.locator("header").getByRole("button", {name:"刷新", exact:true}).click();
    await v6LinuxPage.getByText(/对方 Linux 版本不支持加密安全共享/).waitFor();
    await v6LinuxPage.keyboard.press("F5");
    await v6LinuxPage.getByText(/对方 Linux 版本不支持加密安全共享/).waitFor();

    /* 进入运行状态页验证 Linux 角色面板：不自指跳转、默认保留已启用角色、取消勾选不被弹回 */
    await v6LinuxPage.locator(".nav-item").nth(4).click();
    await v6LinuxPage.locator(".pbp-role-panel").waitFor();
    assert.doesNotMatch(await v6LinuxPage.locator(".pbp-role-panel").innerText(), /使用\s*root\s*启动/);
    assert.doesNotMatch(await v6LinuxPage.locator(".readiness-grid").innerText(), /请前往「运行状态」/);
    const shareCheck = v6LinuxPage.locator(".pbp-role-row").nth(0).locator(".pbp-role-input");
    const connectCheck = v6LinuxPage.locator(".pbp-role-row").nth(1).locator(".pbp-role-input");
    assert.equal(await shareCheck.isChecked(), true);
    assert.equal(await connectCheck.isChecked(), false);
    await shareCheck.uncheck();
    assert.equal(await shareCheck.isChecked(), false);
    assert.equal(await connectCheck.isChecked(), false);
    assert.equal(await btnV6("配置所选角色").isDisabled(), true);
    await shareCheck.check();
    await connectCheck.check();
    await snapV6("linux-roles");

    await btnV6("配置所选角色").click();
    await v6LinuxPage.locator("dialog").waitFor();
    assert.match(await v6LinuxPage.locator("dialog").innerText(), /polkit/);
    await v6LinuxPage.locator("dialog .btn-primary").click();
    await v6LinuxPage.getByText(/未完成系统授权/).waitFor();
    assert.match(await v6LinuxPage.locator(".pbp-role-row").nth(1).innerText(), /未配置/);

    await v6LinuxPage.evaluate(() => { window.v6RoleMode = "ok"; });
    await btnV6("配置所选角色").click();
    await v6LinuxPage.locator("dialog .btn-primary").click();
    await v6LinuxPage.getByText(/已完成角色配置并重新探测/).waitFor();
    /* 仅面板内展示一份成功反馈，顶部不再重复弹绿条 */
    assert.equal(await v6LinuxPage.locator(".quickstart-page > .notice-success").count(), 0);
    await v6LinuxPage.waitForFunction(() =>
      document.querySelectorAll(".pbp-role-row .status-ok").length === 2
    );

    /* 角色配置就绪后切到「已接入设备」，确认 Linux 虚拟端口 0 正常渲染与监控 */
    await v6LinuxPage.locator(".nav-item").nth(2).click();
    await v6LinuxPage.locator(".pbc-telemetry-strip").waitFor();
    assert.match(await v6LinuxPage.locator(".pbc-port-row").innerText(), /本机虚拟端口 0/);
    assert.match(await v6LinuxPage.locator(".pbc-telemetry-strip").innerText(), /网络延迟低/);
    await snapV6("linux-ports");

    /* 900x620、390x844 窄屏与深色主题（校验 color-scheme: dark） */
    for (const [width, height] of [[900, 620], [390, 844]]) {
      await v6LinuxPage.setViewportSize({width, height});
      await v6LinuxPage.waitForTimeout(220);
      assert(await v6LinuxPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await snapV6(String(width));
    }

    await v6LinuxPage.setViewportSize({width:1220, height:760});
    await v6LinuxPage.locator(".topbar-right button").first().click();
    await v6LinuxPage.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assert.equal(await v6LinuxPage.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
    await v6LinuxPage.locator(".nav-item").nth(4).click();
    await v6LinuxPage.locator(".pbp-role-panel").waitFor();
    await snapV6("dark");

    assert.deepEqual(v6LinuxErrors, []);
    await v6LinuxPage.close();

    /* =====================================================================
     * 0.6.0 macOS SDK 验证模式无头回归
     * 仅显示 3 项导航（接入/安全/状态），首页自动落到 connect，隐藏透明接入与驱动配置
     * ===================================================================== */
    const v6MacPage = await browser.newPage({viewport:{width:1220,height:760}});
    const v6MacErrors = [];
    v6MacPage.setDefaultTimeout(8500);
    v6MacPage.on("pageerror", e => { v6MacErrors.push(e.message); console.log(e.message); });
    await v6MacPage.route("**/*", route => {
      const {hostname,pathname} = new URL(route.request().url());
      if (hostname!=="portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({path:path.join(__dirname,"../dist",pathname==="/" ? "index.html" : pathname)});
    });
    await v6MacPage.addInitScript(() => {
      const host = "192.168.88.70";
      window.v6MacCalls = [];
      window.__TAURI_INTERNALS__ = {invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected:true, protocolVersion:1, appVersion:"0.6.0",
            arch:"aarch64", osVersion:"15.2", secureAgent:true, sdkOnly:true, roleSetup:false,
            resident:true, trayActive:true, platform:"MACOS",
            addresses:["192.168.88.30"], hostTool:false, clientTool:false,
            endpoint:"unix:///tmp/portbridge-sdk.sock"
          };
        }
        const {command, payload} = args;
        window.v6MacCalls.push({command, payload});
        switch (command) {
          case "DISCOVER_HOSTS":
            return [{name:"Windows 共享端", host, appVersion:"0.6.0", platform:"WINDOWS", arch:"x86_64", osVersion:"11"}];
          case "PEER_VERSION": return "0.6.0";
          case "REMOTE_LIST":
            return [{id:"dev-mac-1", busid:"7-2", vidPid:"1a86:55d3", name:"USB-Enhanced-SERIAL CH343", allowed:true, forced:false, state:"remote", client:null}];
          case "RECOVERY_LIST": return [];
          case "SECURITY_STATUS":
            return {
              fingerprint:"AABBCCDDEEFF00112233445566778899",
              guarded:true, listening:false, paused:false, autostart:false,
              peers:[{peer:"peer-win", host, policies:{}}], pairing:[], pairingExpiresAtMs:{},
              codeHost:null, codeExpiresAtMs:null, pending:[], active:[], events:[]
            };
          case "DIAGNOSE":
            return [{id:"network", label:"局域网", state:"ok", detail:"检测到 1 个私网 IPv4 地址。"}];
          default:
            throw Error("unexpected v6 mac command " + command);
        }
      }};
    });
    await v6MacPage.goto("http://portbridge.test/");
    await v6MacPage.getByText("SDK 验证模式").first().waitFor();
    assert.equal(await v6MacPage.locator(".nav-item").count(), 3);
    assert.equal(await v6MacPage.locator(".nav-alert-dot").count(), 0);
    assert.equal(await v6MacPage.locator(".nav-item").filter({hasText:"共享本机设备"}).count(), 0);
    assert.equal(await v6MacPage.locator(".nav-item").filter({hasText:"已接入设备"}).count(), 0);
    await v6MacPage.locator(".pbv2-host-row").waitFor();
    await v6MacPage.locator(".pbv2-host-row").click();
    await v6MacPage.locator(".live-row").first().waitFor();
    await v6MacPage.locator(".live-row").first().click();
    assert.equal(await v6MacPage.getByRole("button", {name:"接入到本机", exact:true}).count(), 0);
    assert.doesNotMatch(await v6MacPage.locator(".quickstart-summary").innerText(), /已接入设备/);
    assert.doesNotMatch(await v6MacPage.locator(".quickstart-flow").innerText(), /首次接入未授权设备/);
    assert.match(await v6MacPage.locator(".live-row").first().innerText(), /可核对/);
    if (process.env.PB_SCREENSHOTS) {
      await v6MacPage.waitForTimeout(220);
      await v6MacPage.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v60-macos-sdk.png"), fullPage:true});
    }
    await v6MacPage.locator(".nav-item").nth(2).click();
    const macStatusText = await v6MacPage.locator(".status-stack section").last().innerText();
    assert.doesNotMatch(macStatusText, /共享工具|接入工具|未找到/);
    assert.match(macStatusText, /SDK 验证/);
    if (process.env.PB_SCREENSHOTS) {
      await v6MacPage.waitForTimeout(220);
      await v6MacPage.screenshot({path:path.join(process.env.PB_SCREENSHOTS, "qa-v60-macos-status.png"), fullPage:true});
    }
    assert.deepEqual(v6MacErrors, []);
    await v6MacPage.close();
    console.log("PASS v0.6.0 cross-platform discovery, Linux role setup & port 0, macOS SDK mode");

    /* =====================================================================
     * 0.7.0 远程电脑与自建中继无头回归（纯模拟 IPC，绝不访问外网或真实驱动）
     * 覆盖：我的电脑（别名/收藏/探测/失败不撤销/查找/撤销）、240.x.y.z 全程隔离、
     * 中继配置/登记/邀请倒计时/取消/停用、LU7 邀请配对、中继 RTT 监控与旧端降级。
     * ===================================================================== */
    const v7Page = await browser.newPage({viewport:{width:1220,height:760}});
    const v7Errors = [];
    v7Page.setDefaultTimeout(8500);
    v7Page.on("pageerror", e => { v7Errors.push(e.message); console.log(e.message); });
    await v7Page.route("**/*", route => {
      const {hostname,pathname} = new URL(route.request().url());
      if (hostname!=="portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({path:path.join(__dirname,"../dist",pathname==="/" ? "index.html" : pathname)});
    });
    await v7Page.addInitScript(() => {
      const PEER_HOME = "a".repeat(64);
      const PEER_LAN = "b".repeat(64);
      const PEER_NEW = "e".repeat(64);
      const RELAY_REF = "240.0.1.9";
      const RELAY_REF_NEW = "240.0.1.10";
      const LAN_IP = "192.168.88.42";
      const INVITE_NEW = "LU7-" + "f".repeat(64) + "-" + "1".repeat(32);
      const state = {
        endpoint: null,
        registered: false,
        inviteExpiresAtMs: null,
        inviteTtlMs: 120_000,
        attached: false,
        forcePairRequired: false,
        recovery: [],
        approvalChecks: 0,
        computers: [
          { peer: PEER_LAN, host: LAN_IP, alias: "工位电脑", favorite: false, relay: false },
          { peer: PEER_HOME, host: RELAY_REF, alias: "", favorite: true, relay: true }
        ],
        peers: [
          { peer: PEER_LAN, host: LAN_IP, policies: {} },
          { peer: PEER_HOME, host: RELAY_REF, policies: {} }
        ],
        events: [
          { time: Math.floor(Date.now() / 1000) - 30, action: "已完成跨网配对", host: RELAY_REF, busid: "" }
        ]
      };
      window.v7State = state;
      window.v7Calls = [];
      window.__TAURI_INTERNALS__ = {invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "0.7.0",
            arch: "x86_64", osVersion: "11", secureAgent: true, sdkOnly: false, roleSetup: false,
            resident: true, trayActive: true, platform: "WINDOWS",
            addresses: ["192.168.88.10"], hostTool: true, clientTool: true,
            endpoint: "pipe://lendusb-v7-mock"
          };
        }
        const { command, payload } = args;
        window.v7Calls.push({ command, payload });
        const mkErr = (code, message) => ({ code, message, retryable: false, detailId: "v7-mock" });
        switch (command) {
          case "DEVICE_LIST": return [];
          case "RECOVERY_LIST": return state.recovery.map(r => ({ ...r }));
          case "DISCOVER_HOSTS": return [];
          case "PEER_VERSION":
            if (typeof payload.host === "string" && payload.host.startsWith("240.")) {
              throw mkErr("INVALID_ARGUMENT", "relay ref leaked to PEER_VERSION");
            }
            return "0.7.0";
          case "DIAGNOSE":
            return [{ id: "network", label: "局域网", state: "ok", detail: "检测到 1 个私网 IPv4 地址。" }];
          case "PORT_LIST":
            return state.attached
              ? [{ port: 1, host: RELAY_REF, busid: "7-2" }]
              : [];
          case "DEVICE_CENTER":
            return {
              favorites: [],
              sessions: state.attached ? [{
                key: "c".repeat(64),
                host: RELAY_REF,
                busid: "7-2",
                port: 1,
                name: "USB-Enhanced-SERIAL CH343",
                vidPid: "1a86:55d3",
                elapsedMs: 42_000,
                upBytes: 2048,
                downBytes: 4096,
                upBps: 512,
                downBps: 1024,
                rttUs: 28_000,
                usbP95Us: null,
                interruptions: 0,
                encrypted: true,
                autoEligible: true,
                path: "relay"
              }] : []
            };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64),
              guarded: true,
              listening: true,
              paused: false,
              autostart: false,
              peers: state.peers,
              pairing: [],
              pairingExpiresAtMs: {},
              codeHost: null,
              codeExpiresAtMs: null,
              pending: [],
              active: [],
              events: state.events
            };
          case "RELAY_STATUS":
            return {
              endpoint: state.endpoint,
              registered: state.registered,
              inviteExpiresAtMs: state.inviteExpiresAtMs,
              computers: state.computers.map(c => ({ ...c }))
            };
          case "RELAY_CONFIGURE":
            state.endpoint = payload.endpoint;
            state.registered = true;
            return true;
          case "RELAY_DISABLE":
            state.endpoint = null;
            state.registered = false;
            state.inviteExpiresAtMs = null;
            return true;
          case "RELAY_INVITE": {
            const expiresAtMs = Date.now() + state.inviteTtlMs;
            state.inviteExpiresAtMs = expiresAtMs;
            return { invite: INVITE_NEW, expiresAtMs };
          }
          case "RELAY_CANCEL":
            state.inviteExpiresAtMs = null;
            return true;
          case "RELAY_JOIN":
            if (!state.computers.some(c => c.peer === PEER_NEW)) {
              state.computers.push({ peer: PEER_NEW, host: RELAY_REF_NEW, alias: "", favorite: false, relay: true });
              state.peers.push({ peer: PEER_NEW, host: RELAY_REF_NEW, policies: {} });
            }
            return { host: RELAY_REF_NEW, peer: PEER_NEW };
          case "PEER_UPDATE":
            state.computers = state.computers.map(c =>
              c.peer === payload.peer ? { ...c, alias: payload.alias, favorite: payload.favorite } : c
            );
            return true;
          case "PEER_PROBE":
            if (payload.peer === PEER_HOME) {
              return { host: RELAY_REF, path: "relay", latencyMs: 42, platform: "WINDOWS", appVersion: "0.7.0" };
            }
            throw mkErr("TRANSPORT_UNAVAILABLE", "peer offline");
          case "REMOTE_LIST":
            if (payload.host !== RELAY_REF) throw mkErr("TRANSPORT_UNAVAILABLE", "unexpected host");
            if (state.forcePairRequired) {
              throw mkErr("PAIR_REQUIRED", "peer revoked trust " + RELAY_REF);
            }
            return [{
              id: "dev-relay-1",
              busid: "7-2",
              vidPid: "1a86:55d3",
              name: "USB-Enhanced-SERIAL CH343",
              allowed: true,
              forced: false,
              state: "remote",
              client: null
            }];
          case "CLAIM":
            state.approvalChecks = 0;
            return { ticket: "7".repeat(64) };
          case "CHECK_APPROVAL":
            state.approvalChecks += 1;
            return state.approvalChecks >= 1 ? "approved" : "waiting";
          case "RESUME_CLAIM":
            state.attached = true;
            return [{ port: 1, host: RELAY_REF, busid: "7-2" }];
          case "REVOKE_PEER":
            state.computers = state.computers.filter(c => c.peer !== payload.peer);
            state.peers = state.peers.filter(p => p.peer !== payload.peer);
            return true;
          default:
            throw mkErr("UNSUPPORTED", "unexpected v7 command " + command);
        }
      }};
    });
    const snapV7 = async (name) => {
      if (!process.env.PB_SCREENSHOTS) return;
      await v7Page.waitForTimeout(200);
      await v7Page.screenshot({path: path.join(process.env.PB_SCREENSHOTS, `qa-v70-${name}.png`), fullPage: true});
    };
    const V7_KEY = "0123456789abcdef".repeat(4);
    const V7_JOIN_INVITE = "LU7-" + "c".repeat(64) + "-" + "d".repeat(32);

    await v7Page.goto("http://portbridge.test/");
    await v7Page.locator(".nav-item").nth(1).click();
    await v7Page.getByRole("heading", { name: "我的电脑" }).waitFor();

    /* 收藏电脑置顶且严禁暴露 240.0.1.9 */
    const firstComputerText = await v7Page.locator(".pbr7-row").first().innerText();
    assert.match(firstComputerText, /中继电脑 aaaaaaaa/);
    assert.match(firstComputerText, /未检测/);
    assert.doesNotMatch(await v7Page.locator("body").innerText(), /240\.0\.1\.9/);

    /* 拒绝在局域网地址栏手动输入 240.x.y.z */
    const addrInput = v7Page.getByLabel("共享电脑的局域网 IPv4 地址");
    await addrInput.fill("240.0.1.2");
    assert.match(await v7Page.locator("#connect-address-hint").innerText(), /中继引用/);
    assert.equal(await v7Page.getByRole("button", { name: "查找设备", exact: true }).first().isDisabled(), true);
    await addrInput.fill("");

    /* 主动探测在线（中继）与探测失败（不视作已撤销） */
    await v7Page.locator(".pbr7-row").first().getByRole("button", { name: "探测" }).click();
    await v7Page.waitForFunction(() => document.querySelector(".pbr7-row")?.innerText.includes("42 ms"));
    assert.match(await v7Page.locator(".pbr7-row").first().innerText(), /在线.*中继.*42 ms.*Windows.*v0\.7\.0/s);
    await v7Page.locator(".pbr7-row").nth(1).getByRole("button", { name: "探测" }).click();
    await v7Page.waitForFunction(() => document.querySelectorAll(".pbr7-row")[1]?.innerText.includes("不代表已撤销授权"));
    assert.equal(await v7Page.locator(".pbr7-row").count(), 2);

    /* 内联重命名（≤40 字） */
    await v7Page.locator(".pbr7-row").first().getByRole("button", { name: "重命名" }).click();
    await v7Page.locator(".pbr7-rename-form input").fill("家中工作站");
    await v7Page.locator(".pbr7-rename-form").getByRole("button", { name: "保存" }).click();
    await v7Page.waitForFunction(() => document.querySelector(".pbr7-row")?.innerText.includes("家中工作站"));
    await snapV7("connect");

    /* 粘贴一次性邀请完成配对：提交即清内存、不落盘、不自动接入 */
    const joinInput = v7Page.getByLabel("粘贴跨网邀请码");
    assert.equal(await joinInput.getAttribute("type"), "password");
    await joinInput.fill(V7_JOIN_INVITE);
    await v7Page.getByRole("button", { name: "完成配对" }).click();
    await v7Page.waitForFunction(() => document.querySelectorAll(".pbr7-row").length === 3);
    assert.equal(await joinInput.inputValue(), "");
    const callsAfterJoin = await v7Page.evaluate(() => window.v7Calls.map(c => c.command));
    assert.equal(callsAfterJoin.includes("REMOTE_LIST"), false);
    assert.equal(callsAfterJoin.includes("CLAIM"), false);
    const storageAfterJoin = await v7Page.evaluate(() => JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } }));
    assert.equal(storageAfterJoin.includes(V7_JOIN_INVITE), false);
    assert.equal(storageAfterJoin.includes("240.0.1.10"), false);

    /* 点选中继电脑查找设备并走审批接入流程；全程不泄 240.0.1.9，不传给 PEER_VERSION/DIAGNOSE/DISCOVER_HOSTS */
    await v7Page.locator(".pbr7-row").first().getByRole("button", { name: "查找设备" }).click();
    await v7Page.locator(".live-row").first().waitFor();
    assert.equal(await v7Page.locator(".pbr7-source-bar").innerText().then(t => t.includes("家中工作站")), true);
    assert.doesNotMatch(await v7Page.locator("body").innerText(), /240\.0\.1\.9/);
    await v7Page.locator(".live-row").first().click();
    await v7Page.getByRole("button", { name: "接入到本机" }).click();
    await v7Page.locator("dialog[open]").waitFor();
    assert.match(await v7Page.locator("dialog[open]").innerText(), /家中工作站/);
    assert.doesNotMatch(await v7Page.locator("dialog[open]").innerText(), /240\.0\.1\.9/);
    await v7Page.locator("dialog[open]").getByRole("button", { name: "接入到本机" }).click();

    /* 自动续接进入已接入设备页，验证中继 RTT 文案与未测语义 */
    await v7Page.locator(".pbc-telemetry-strip").waitFor({ timeout: 8500 });
    assert.match(await v7Page.locator(".pbc-telemetry-strip").innerText(), /中继/);
    assert.doesNotMatch(await v7Page.locator("body").innerText(), /240\.0\.1\.9/);
    await v7Page.locator(".pbc-telemetry-strip").getByRole("button", { name: "详情" }).click();
    const v7DetailText = await v7Page.locator(".pbc-telemetry-detail-wrap").innerText();
    assert.match(v7DetailText, /到中继 RTT/);
    assert.match(v7DetailText, /28 ms/);
    assert.match(v7DetailText, /本机到中继这一段/);
    assert.match(v7DetailText, /未测/);
    await snapV7("ports-relay");

    const storageAfterClaim = await v7Page.evaluate(() => JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } }));
    assert.equal(storageAfterClaim.includes("240.0.1.9"), false);
    const leakedRelayCalls = await v7Page.evaluate(() =>
      window.v7Calls.filter(c =>
        ["PEER_VERSION", "DISCOVER_HOSTS", "DIAGNOSE"].includes(c.command) &&
        JSON.stringify(c.payload || {}).includes("240.")
      )
    );
    assert.deepEqual(leakedRelayCalls, []);

    /* 安全管理 -> 设置：配置中继、校验密钥提交清空、生成邀请并验证倒计时递减、取消与停用 */
    await v7Page.locator(".nav-item").nth(3).click();
    await v7Page.getByRole("button", { name: "设置", exact: true }).click();
    await v7Page.getByRole("heading", { name: "中继服务与跨网邀请" }).waitFor();
    const keyInput = v7Page.locator("#pbr7-relay-key");
    assert.equal(await keyInput.getAttribute("type"), "password");
    await v7Page.locator("#pbr7-relay-endpoint").fill("relay.example.com:8443");
    await keyInput.fill(V7_KEY);
    await v7Page.getByRole("button", { name: "保存并启用中继" }).click();
    await v7Page.waitForFunction(() => document.querySelector(".pbr7-settings-card")?.innerText.includes("已登记"));
    assert.equal(await keyInput.inputValue(), "");
    const storageAfterCfg = await v7Page.evaluate(() => JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } }));
    assert.equal(storageAfterCfg.includes(V7_KEY), false);

    await v7Page.getByRole("button", { name: "生成跨网邀请" }).click();
    const timerLoc = v7Page.locator(".pbr7-countdown");
    await timerLoc.waitFor();
    const t1 = parseInt((await timerLoc.innerText()).match(/(\d+)/)[1], 10);
    await v7Page.waitForTimeout(1300);
    const t2 = parseInt((await timerLoc.innerText()).match(/(\d+)/)[1], 10);
    assert(t2 < t1, `invite countdown should decrement: ${t1} -> ${t2}`);
    const storageAfterInvite = await v7Page.evaluate(() => JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } }));
    assert.equal(storageAfterInvite.includes("LU7-"), false);
    await snapV7("settings-invite");

    /* 900x620、390x844 与深色主题零横向溢出 */
    for (const [width, height] of [[900, 620], [390, 844]]) {
      await v7Page.setViewportSize({ width, height });
      await v7Page.waitForTimeout(220);
      assert(await v7Page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await snapV7(String(width));
    }
    await v7Page.setViewportSize({ width: 1220, height: 760 });
    await v7Page.locator(".topbar-right button").first().click();
    await v7Page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assert.equal(await v7Page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
    await snapV7("dark");

    await v7Page.getByRole("button", { name: "取消邀请" }).click();
    await timerLoc.waitFor({ state: "hidden" });

    /* 改配中继须二次确认（列出断开/取消/清除风险，绝不回显新密钥）；取消不覆盖 */
    const V7_KEY_2 = "fedcba9876543210".repeat(4);
    await v7Page.locator("#pbr7-relay-endpoint").fill("relay2.example.com:9443");
    await keyInput.fill(V7_KEY_2);
    await v7Page.getByRole("button", { name: "保存并启用中继" }).click();
    assert.equal(await keyInput.inputValue(), "");
    await v7Page.locator("dialog[open]").waitFor();
    const reconfigDialogText = await v7Page.locator("dialog[open]").innerText();
    assert.match(reconfigDialogText, /替换中继配置/);
    assert.match(reconfigDialogText, /断开当前通过中继连接的设备/);
    assert.match(reconfigDialogText, /取消未过期邀请/);
    assert.match(reconfigDialogText, /1 台已接入/);
    assert.equal(reconfigDialogText.includes(V7_KEY_2), false);
    await v7Page.locator("dialog[open]").getByRole("button", { name: "取消", exact: true }).click();
    await v7Page.locator("dialog[open]").waitFor({ state: "hidden" });
    assert.match(await v7Page.locator(".pbr7-settings-card").innerText(), /relay\.example\.com:8443/);

    await v7Page.locator("#pbr7-relay-endpoint").fill("relay2.example.com:9443");
    await keyInput.fill(V7_KEY_2);
    await v7Page.getByRole("button", { name: "保存并启用中继" }).click();
    assert.equal(await keyInput.inputValue(), "");
    await v7Page.locator("dialog[open]").getByRole("button", { name: "替换中继配置" }).click();
    await v7Page.waitForFunction(() => document.querySelector(".pbr7-settings-card")?.innerText.includes("relay2.example.com:9443"));
    const storageAfterReconfig = await v7Page.evaluate(() => JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } }));
    assert.equal(storageAfterReconfig.includes(V7_KEY_2), false);

    /* 邀请到期自动清除原文并给出明确过期重发提示 */
    await v7Page.evaluate(() => { window.v7State.inviteTtlMs = 2100; });
    await v7Page.getByRole("button", { name: "生成跨网邀请" }).click();
    await v7Page.locator(".pbr7-invite-box").waitFor();
    await v7Page.waitForFunction(() => document.querySelector(".pbr7-invite-block")?.innerText.includes("已过期"), { timeout: 6000 });
    assert.equal(await v7Page.locator(".pbr7-invite-box").count(), 0);
    assert.match(await v7Page.locator(".pbr7-invite-block").innerText(), /重新生成/);

    /* 停用中继须二次确认（列出断开/取消/清除旧配置） */
    await v7Page.getByRole("button", { name: "停用中继" }).click();
    await v7Page.locator("dialog[open]").waitFor();
    const disableDialogText = await v7Page.locator("dialog[open]").innerText();
    assert.match(disableDialogText, /断开当前通过中继连接的设备/);
    assert.match(disableDialogText, /清除旧中继配置/);
    await v7Page.locator("dialog[open]").getByRole("button", { name: "停用中继" }).click();
    await v7Page.waitForFunction(() => document.querySelector(".pbr7-settings-card")?.innerText.includes("未配置"));

    /* P1-1：断连恢复面板隐藏 240.0.1.9 且点击「重新查找」不将其填入局域网地址框 */
    await v7Page.evaluate(() => {
      window.v7State.attached = false;
      window.v7State.recovery = [{ host: "240.0.1.9", busid: "7-2", port: 1, state: "ready" }];
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await v7Page.locator(".nav-item").nth(2).click();
    await v7Page.locator(".pbr-recovery").waitFor();
    const recText = await v7Page.locator(".pbr-recovery").innerText();
    const recRetryAria = await v7Page.locator(".pbr-recovery").getByRole("button", { name: /重新查找/ }).getAttribute("aria-label");
    assert.match(recText, /家中工作站/);
    assert.doesNotMatch(recText, /240\.0\.1\.9/);
    assert.match(recRetryAria || "", /家中工作站/);
    assert.doesNotMatch(recRetryAria || "", /240\.0\.1\.9/);
    await v7Page.locator(".pbr-recovery").getByRole("button", { name: /重新查找/ }).click();
    await v7Page.locator(".live-row").first().waitFor();
    assert.match(await v7Page.locator(".pbr7-source-bar").innerText(), /家中工作站/);
    assert.doesNotMatch(await v7Page.locator("body").innerText(), /240\.0\.1\.9/);

    /* P1-2：中继电脑遇 PAIR_REQUIRED 时引导重新通过 LU7- 邀请配对，禁止发起局域网 PAIR_REQUEST */
    await v7Page.evaluate(() => {
      window.v7State.recovery = [];
      window.v7State.forcePairRequired = true;
    });
    await v7Page.getByRole("button", { name: "更换电脑", exact: true }).click();
    await v7Page.locator(".pbr7-row").first().getByRole("button", { name: "查找设备" }).click();
    await v7Page.locator(".pbs-pair-panel").waitFor();
    const relayPairText = await v7Page.locator(".pbs-pair-panel").innerText();
    assert.match(relayPairText, /家中工作站/);
    assert.match(relayPairText, /LU7-/);
    assert.match(relayPairText, /通过邀请配对/);
    assert.equal(await v7Page.getByRole("button", { name: /申请配对/ }).count(), 0);
    assert.equal(await v7Page.getByLabel(/6 位配对码/).count(), 0);
    assert.doesNotMatch(await v7Page.locator("body").innerText(), /240\.0\.1\.9/);
    const pairLeakCalls = await v7Page.evaluate(() =>
      window.v7Calls.filter(c => ["PAIR_REQUEST", "PAIR_CONNECT"].includes(c.command))
    );
    assert.deepEqual(pairLeakCalls, []);
    await snapV7("relay-reinvite");
    await v7Page.evaluate(() => { window.v7State.forcePairRequired = false; });

    /* 安全管理 -> 可信电脑：不泄露 240.0.1.9，并可通过确认框撤销信任 */
    await v7Page.locator(".nav-item").nth(3).click();
    await v7Page.getByRole("button", { name: /可信电脑/ }).click();
    assert.doesNotMatch(await v7Page.locator("body").innerText(), /240\.0\.1\.9/);
    assert.match(await v7Page.locator(".pbs-section").last().innerText(), /家中工作站/);
    await v7Page.locator(".pbs-row").filter({ hasText: "家中工作站" }).getByRole("button", { name: "撤销信任" }).click();
    await v7Page.locator("dialog[open]").waitFor();
    assert.match(await v7Page.locator("dialog[open]").innerText(), /家中工作站/);
    await v7Page.locator("dialog[open]").getByRole("button", { name: "撤销信任" }).click();
    await v7Page.waitForFunction(() => !document.querySelector(".pbs-section:last-of-type")?.innerText.includes("家中工作站"));
    assert.equal(await v7Page.locator(".pbs-row").filter({ hasText: "家中工作站" }).count(), 0);

    assert.deepEqual(v7Errors, []);
    await v7Page.close();

    /* 0.7.0 旧端无新 IPC（UNSUPPORTED）静默降级回归 */
    const v7LegacyPage = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v7LegacyErrors = [];
    v7LegacyPage.setDefaultTimeout(8500);
    v7LegacyPage.on("pageerror", e => { v7LegacyErrors.push(e.message); console.log(e.message); });
    await v7LegacyPage.route("**/*", route => {
      const {hostname,pathname} = new URL(route.request().url());
      if (hostname!=="portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({path:path.join(__dirname,"../dist",pathname==="/" ? "index.html" : pathname)});
    });
    await v7LegacyPage.addInitScript(() => {
      window.__TAURI_INTERNALS__ = {invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "0.6.0",
            arch: "x86_64", osVersion: "11", secureAgent: true, sdkOnly: false, roleSetup: false,
            resident: true, trayActive: true, platform: "WINDOWS",
            addresses: ["192.168.88.10"], hostTool: true, clientTool: true,
            endpoint: "pipe://lendusb-v6-legacy"
          };
        }
        const { command } = args;
        switch (command) {
          case "DEVICE_LIST": return [];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            throw { code: "UNSUPPORTED", message: "unknown command RELAY_STATUS", retryable: false, detailId: "old-v6" };
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "old-v6" };
        }
      }};
    });
    await v7LegacyPage.goto("http://portbridge.test/");
    await v7LegacyPage.locator(".nav-item").nth(1).click();
    await v7LegacyPage.waitForTimeout(250);
    assert.equal(await v7LegacyPage.getByRole("heading", { name: "我的电脑" }).count(), 0);
    assert.equal(await v7LegacyPage.getByRole("heading", { name: "通过邀请配对" }).count(), 0);
    await v7LegacyPage.locator(".nav-item").nth(3).click();
    await v7LegacyPage.getByRole("button", { name: "设置", exact: true }).click();
    await v7LegacyPage.waitForTimeout(200);
    assert.equal(await v7LegacyPage.getByRole("heading", { name: "中继服务与跨网邀请" }).count(), 0);
    assert.deepEqual(v7LegacyErrors, []);
    await v7LegacyPage.close();
    console.log("PASS v0.7.0 relay settings, invite countdown, join, my computers, probe, RTT path & legacy fallback");

    /* =====================================================================
     * 0.8.0 智能自动接入、统一设备中心、逐项批量操作、通知中心、2s 热插拔、
     * 中继测试/流量与关于页本地更新检查无头回归（纯模拟 IPC，绝不访问外网或真实驱动）
     * ===================================================================== */
    const v8Page = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v8Errors = [];
    v8Page.setDefaultTimeout(9000);
    v8Page.on("pageerror", e => { v8Errors.push(e.message); console.log(e.message); });
    await v8Page.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v8Page.addInitScript(() => {
      const KEY_SER = "a".repeat(64);
      const KEY_DISK = "b".repeat(64);
      const KEY_LIVE = "d".repeat(64);
      const PEER_HOME = "c".repeat(64);
      const RELAY_REF = "240.0.1.9";
      const LAN_IP = "192.168.88.21";
      const retryDeadline = Date.now() + 9000;
      const state = {
        retryDeadline,
        localDevices: [
          { id: "loc-1", busid: "1-2", vidPid: "1a86:7523", name: "USB Serial CH340", allowed: true, forced: false, state: "available", client: null }
        ],
        remoteDevices: [
          { id: "rem-live-1", busid: "6-1", vidPid: "045e:028e", name: "Xbox 360 Wireless Receiver", allowed: true, forced: false, state: "remote", client: null }
        ],
        localPolls: 0,
        remotePolls: 0,
        ports: [
          { port: 1, host: RELAY_REF, busid: "7-2" }
        ],
        favorites: [
          {
            key: KEY_SER, host: LAN_IP, busid: "3-1", name: "ESP32-S3 Serial", vidPid: "303a:1001",
            autoRecover: true, autoEligible: true, state: "saved",
            onStartup: true, onOnline: true, allowRelay: false,
            automation: "waiting", reason: "目标电脑暂未开启共享，等待复查", retryInMs: 9000
          },
          {
            key: KEY_DISK, host: LAN_IP, busid: "4-1", name: "SanDisk USB 大容量存储", vidPid: "0781:5581",
            autoRecover: false, autoEligible: false, state: "manual",
            onStartup: false, onOnline: false, allowRelay: false,
            automation: "manual", reason: "存储设备需手动确认", retryInMs: null
          }
        ],
        sessions: [
          {
            key: KEY_LIVE, host: RELAY_REF, busid: "7-2", port: 1,
            name: "USB-Enhanced-SERIAL CH343", vidPid: "1a86:55d3",
            elapsedMs: 55_000, upBytes: 8192, downBytes: 16384,
            upBps: 512, downBps: 1024, rttUs: 26_000, usbP95Us: null,
            interruptions: 0, encrypted: true, autoEligible: true, path: "relay"
          }
        ]
      };
      window.v8State = state;
      window.v8Calls = [];
      const mkCenter = () => ({
        favorites: state.favorites.map(f => ({
          ...f,
          retryInMs:
            f.automation === "waiting" && f.retryInMs !== null
              ? Math.max(0, state.retryDeadline - Date.now())
              : f.retryInMs
        })),
        sessions: state.sessions.map(s => ({ ...s }))
      });
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "0.8.0",
            arch: "x86_64", osVersion: "11", secureAgent: true, sdkOnly: false, roleSetup: false,
            resident: true, trayActive: true, platform: "WINDOWS",
            addresses: ["192.168.88.10"], hostTool: true, clientTool: true,
            endpoint: "pipe://lendusb-v8-mock"
          };
        }
        const { command, payload } = args;
        window.v8Calls.push({ command, payload });
        const mkErr = (code, message) => ({ code, message, retryable: false, detailId: "v8-mock" });
        switch (command) {
          case "DEVICE_LIST":
            state.localPolls += 1;
            return state.localDevices.map(d => ({ ...d }));
          case "REMOTE_LIST":
            if (payload.host === LAN_IP) {
              state.remotePolls += 1;
              return state.remoteDevices.map(d => ({ ...d }));
            }
            return [];
          case "PEER_VERSION":
            return "0.8.0";
          case "PORT_LIST": return state.ports.map(p => ({ ...p }));
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "DEVICE_CENTER": return mkCenter();
          case "FAVORITE_AUTOMATION":
            state.favorites = state.favorites.map(f =>
              f.key === payload.key
                ? {
                    ...f,
                    onStartup: payload.onStartup,
                    onOnline: payload.onOnline,
                    autoRecover: payload.autoRecover,
                    allowRelay: payload.allowRelay
                  }
                : f
            );
            return mkCenter();
          case "CANCEL_AUTOMATION":
            state.favorites = state.favorites.map(f =>
              f.key === payload.key
                ? { ...f, automation: "stopped", reason: "用户已停止本轮自动尝试", retryInMs: null }
                : f
            );
            return mkCenter();
          case "FAVORITE_RESOLVE": {
            const fav = state.favorites.find(f => f.key === payload.key);
            if (!fav) throw mkErr("DEVICE_GONE", "missing favorite");
            return {
              host: fav.host,
              device: {
                id: "dev-" + fav.key.slice(0, 6),
                busid: fav.busid, vidPid: fav.vidPid, name: fav.name,
                allowed: true, forced: false, state: "remote", client: null
              }
            };
          }
          case "CLAIM":
            state.ports.push({ port: 2, host: LAN_IP, busid: "3-1" });
            return state.ports.map(p => ({ ...p }));
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [{ peer: PEER_HOME, host: RELAY_REF, policies: {} }],
              pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return {
              endpoint: "relay.example.com:43242",
              registered: true,
              inviteExpiresAtMs: null,
              computers: [{ peer: PEER_HOME, host: RELAY_REF, alias: "家中工作站", favorite: true, relay: true }]
            };
          case "RELAY_TEST":
            return { latencyMs: 37 };
          case "CHECK_UPDATE":
            return {
              version: "0.8.1",
              filename: "LendUSB-0.8.1-setup.exe",
              verified: true,
              notes: "优化热插拔与中继重连提示"
            };
          case "DIAGNOSE":
            return [{ id: "network", label: "局域网", state: "ok", detail: "检测到 1 个私网 IPv4 地址。" }];
          default:
            throw mkErr("UNSUPPORTED", "unexpected v8 command " + command);
        }
      }};
    });
    const snapV8 = async (name) => {
      if (!process.env.PB_SCREENSHOTS) return;
      await v8Page.waitForTimeout(220);
      await v8Page.screenshot({ path: path.join(process.env.PB_SCREENSHOTS, `qa-v80-${name}.png`), fullPage: true });
    };

    await v8Page.goto("http://portbridge.test/");
    await v8Page.locator(".nav-item").nth(2).click();
    await v8Page.locator(".pba-auto-box").first().waitFor();

    /* 四开关、原因、重试倒计时递减与停止自动；不支持自动接入的存储设备必须禁用全部四项（含允许使用中继） */
    const diskAutoBox = v8Page.locator(".pba-auto-box").nth(1);
    assert.equal(await diskAutoBox.getByLabel("允许使用中继").isDisabled(), true);
    assert.equal(await diskAutoBox.locator('input[type="checkbox"]:disabled').count(), 4);
    const autoText1 = await v8Page.locator(".pba-auto-box").first().innerText();
    assert.match(autoText1, /等待重试/);
    assert.match(autoText1, /目标电脑暂未开启共享/);
    const r1 = parseInt((autoText1.match(/(\d+)\s*秒后重试/) || [])[1], 10);
    await v8Page.waitForTimeout(1300);
    const autoText2 = await v8Page.locator(".pba-auto-box").first().innerText();
    const r2 = parseInt((autoText2.match(/(\d+)\s*秒后重试/) || [])[1], 10);
    assert(r2 < r1, `retry countdown should decrement: ${r1} -> ${r2}`);
    await snapV8("favorites-automation");

    await v8Page.locator(".pba-auto-box").first().getByLabel("上线后接入").click();
    await v8Page.waitForFunction(() => window.v8Calls.some(c => c.command === "FAVORITE_AUTOMATION"));
    const favAutoCall = await v8Page.evaluate(() => window.v8Calls.find(c => c.command === "FAVORITE_AUTOMATION"));
    assert.deepEqual(Object.keys(favAutoCall.payload).sort(), ["allowRelay", "autoRecover", "key", "onOnline", "onStartup"]);
    assert.equal(favAutoCall.payload.onOnline, false);

    await v8Page.getByRole("button", { name: "停止自动" }).click();
    await v8Page.waitForFunction(() => window.v8Calls.some(c => c.command === "CANCEL_AUTOMATION"));
    assert.match(await v8Page.locator(".pba-auto-box").first().innerText(), /本轮已停止/);

    /* 切换统一设备中心：分组、置顶、别名、搜索与 240.x 隔离 */
    await v8Page.getByRole("button", { name: "统一设备中心" }).click();
    await v8Page.getByRole("heading", { name: "统一设备中心" }).waitFor();
    assert.doesNotMatch(await v8Page.locator("body").innerText(), /240\.0\.1\.9/);
    assert.match(await v8Page.locator(".pba-group-title").first().innerText(), /本机/);
    await v8Page.locator(".pba-row").first().getByRole("button", { name: "置顶" }).click();
    await v8Page.locator(".pba-row").first().getByRole("button", { name: "别名" }).click();
    await v8Page.locator(".pba-rename-input").fill("调试串口板");
    await v8Page.locator(".pba-rename-form").getByRole("button", { name: "保存" }).click();
    await v8Page.waitForFunction(() => document.body.innerText.includes("调试串口板"));
    await snapV8("center");

    /* 逐项批量接入：第 1 项确认接入，第 2 项存储设备弹出风险提示后取消跳过 */
    await v8Page.getByLabel(/勾选 ESP32-S3 Serial 用于批量操作/).check();
    await v8Page.getByLabel(/勾选 SanDisk USB 大容量存储 用于批量操作/).check();
    await v8Page.getByRole("button", { name: /批量接入 \(2\)/ }).click();
    await v8Page.locator("dialog[open]").waitFor();
    assert.match(await v8Page.locator("dialog[open]").innerText(), /第 1\/2 项/);
    await v8Page.locator("dialog[open]").getByRole("button", { name: /接入到本机/ }).click();
    await v8Page.locator("dialog[open]").waitFor();
    const batchDialog2 = await v8Page.locator("dialog[open]").innerText();
    assert.match(batchDialog2, /第 2\/2 项/);
    assert.match(batchDialog2, /存储设备/);
    await v8Page.locator("dialog[open]").getByRole("button", { name: "取消", exact: true }).click();
    await v8Page.locator(".pba-batch-results").waitFor();
    const batchSummary = await v8Page.locator(".pba-batch-results").innerText();
    assert.match(batchSummary, /ESP32-S3 Serial.*已完成/);
    assert.match(batchSummary, /SanDisk USB 大容量存储.*已跳过/);

    /* 消息通知中心：验证数字键 2 与 F5 不穿透切页或触发后台 DISCOVER_HOSTS */
    await v8Page.locator(".topbar-right").getByRole("button", { name: /打开消息通知/ }).click();
    await v8Page.locator(".pba-notif-dialog").waitFor();
    const discBeforeNotif = await v8Page.evaluate(() => window.v8Calls.filter(c => c.command === "DISCOVER_HOSTS").length);
    await v8Page.keyboard.press("2");
    await v8Page.keyboard.press("F5");
    await v8Page.waitForTimeout(200);
    assert.match(await v8Page.locator(".page-title").innerText(), /已接入设备/);
    assert.equal(await v8Page.evaluate(() => window.v8Calls.filter(c => c.command === "DISCOVER_HOSTS").length), discBeforeNotif);
    assert.match(await v8Page.locator(".pba-notif-dialog").innerText(), /批量接入/);
    await snapV8("notifications");
    await v8Page.keyboard.press("Escape");
    await v8Page.locator(".pba-notif-dialog").waitFor({ state: "hidden" });

    /* 中继连通性测试与直连/中继/USB P95 分离展示 */
    await v8Page.locator(".nav-item").nth(3).click();
    const pollsBeforeSec = await v8Page.evaluate(() => window.v8State.localPolls);
    await v8Page.waitForTimeout(2400);
    const pollsAfterSec = await v8Page.evaluate(() => window.v8State.localPolls);
    assert(pollsAfterSec > pollsBeforeSec, `security page should poll local DEVICE_LIST every 2s: ${pollsBeforeSec} -> ${pollsAfterSec}`);

    await v8Page.getByRole("button", { name: "设置", exact: true }).click();
    await v8Page.getByRole("button", { name: "测试连通性" }).click();
    await v8Page.waitForFunction(() => document.querySelector(".pbr7-settings-card")?.innerText.includes("37 ms"));
    const relayMetricsText = await v8Page.locator(".pba-relay-metrics").innerText();
    assert.match(relayMetricsText, /直连 RTT/);
    assert.match(relayMetricsText, /到中继 RTT/);
    assert.match(relayMetricsText, /26 ms/);
    assert.match(relayMetricsText, /USB P95/);
    assert.match(relayMetricsText, /未测/);
    await snapV8("relay-test");

    /* 关于页本地更新检查（旧端缺省 signature 视同未验证，隐藏未验签说明，不承诺联网更新） */
    await v8Page.getByRole("button", { name: "关于 LendUSB" }).click();
    await v8Page.getByRole("button", { name: "检查本地更新" }).click();
    await v8Page.waitForFunction(() => document.querySelector(".pba-update-box")?.innerText.includes("0.8.1"));
    const updateText = await v8Page.locator(".pba-update-box").innerText();
    assert.match(updateText, /LendUSB-0\.8\.1-setup\.exe/);
    assert.match(updateText, /未找到发布签名/);
    assert.match(updateText, /未验证签名/);
    assert.doesNotMatch(updateText, /发布签名已验证/);
    assert.doesNotMatch(updateText, /优化热插拔与中继重连提示/);
    assert.match(updateText, /不联网下载/);
    assert.match(updateText, /不自动安装/);
    await snapV8("about-update");
    await v8Page.keyboard.press("Escape");

    /* 验证先在接入页明确选择主机后，切回统一设备中心按 1000ms 真实轮询本机与该远程主机（绝不扫未知主机） */
    await v8Page.locator(".nav-item").nth(1).click();
    await v8Page.getByLabel("共享电脑的局域网 IPv4 地址").fill("192.168.88.21");
    await v8Page.getByRole("button", { name: "查找设备", exact: true }).first().click();
    await v8Page.locator(".live-row").first().waitFor();
    await v8Page.locator(".nav-item").nth(2).click();
    await v8Page.getByRole("button", { name: "统一设备中心" }).click();
    await v8Page.getByRole("heading", { name: "统一设备中心" }).waitFor();
    const lp1 = await v8Page.evaluate(() => window.v8State.localPolls);
    const rp1 = await v8Page.evaluate(() => window.v8State.remotePolls);
    await v8Page.evaluate(() => {
      window.v8State.localDevices.push({
        id: "loc-2", busid: "1-5", vidPid: "303a:1001", name: "新插入 ESP32-C3",
        allowed: true, forced: false, state: "available", client: null
      });
      window.v8State.remoteDevices.push({
        id: "rem-live-2", busid: "6-2", vidPid: "1a86:7523", name: "远端新插入串口",
        allowed: true, forced: false, state: "remote", client: null
      });
    });
    await v8Page.waitForFunction(
      () => document.body.innerText.includes("新插入 ESP32-C3") && document.body.innerText.includes("远端新插入串口"),
      { timeout: 2200 }
    );
    const lp2 = await v8Page.evaluate(() => window.v8State.localPolls);
    const rp2 = await v8Page.evaluate(() => window.v8State.remotePolls);
    assert(lp2 > lp1 && rp2 > rp1, `unified center should actively poll local & explicit remote within <2s: local ${lp1}->${lp2}, remote ${rp1}->${rp2}`);
    await snapV8("center");

    /* 恢复视图清理，再检查已停用前切换离开时不再无谓刷远端 */
    await v8Page.evaluate(() => {
      window.v8State.localDevices.pop();
      window.v8State.remoteDevices.pop();
    });
    await v8Page.waitForFunction(() => !document.body.innerText.includes("新插入 ESP32-C3"), { timeout: 2200 });
    /* 900x620、390x844 与深色主题零横向溢出 */
    for (const [width, height] of [[900, 620], [390, 844]]) {
      await v8Page.setViewportSize({ width, height });
      await v8Page.waitForTimeout(220);
      assert(await v8Page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await snapV8(String(width));
    }
    await v8Page.setViewportSize({ width: 1220, height: 760 });
    await v8Page.locator(".topbar-right button").filter({ hasText: /深色|浅色/ }).click();
    await v8Page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assert.equal(await v8Page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
    await snapV8("dark");
    assert.deepEqual(v8Errors, []);
    await v8Page.close();

    /* 0.8.0 对 0.7.1 老端兼容回退：缺新字段隐藏 0.8 选项，RELAY_TEST UNSUPPORTED 静默隐藏 */
    const v8LegacyPage = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v8LegacyErrors = [];
    v8LegacyPage.setDefaultTimeout(8500);
    v8LegacyPage.on("pageerror", e => { v8LegacyErrors.push(e.message); console.log(e.message); });
    await v8LegacyPage.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v8LegacyPage.addInitScript(() => {
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "0.7.1",
            arch: "x86_64", osVersion: "11", secureAgent: true, sdkOnly: false, roleSetup: false,
            resident: true, trayActive: true, platform: "WINDOWS",
            addresses: ["192.168.88.10"], hostTool: true, clientTool: true,
            endpoint: "pipe://lendusb-v71-mock"
          };
        }
        const { command } = args;
        switch (command) {
          case "DEVICE_LIST": return [];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "DEVICE_CENTER":
            return {
              favorites: [{
                key: "e".repeat(64), host: "192.168.88.21", busid: "2-1",
                name: "Xbox 360 Controller", vidPid: "045e:028e",
                autoRecover: false, autoEligible: true, state: "saved"
              }],
              sessions: []
            };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return { endpoint: "relay.example.com:43242", registered: true, inviteExpiresAtMs: null, computers: [] };
          case "RELAY_TEST":
            throw { code: "UNSUPPORTED", message: "unknown command RELAY_TEST", retryable: false, detailId: "old-v71" };
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "old-v71" };
        }
      }};
    });
    await v8LegacyPage.goto("http://portbridge.test/");
    await v8LegacyPage.locator(".nav-item").nth(2).click();
    await v8LegacyPage.locator(".pbc-favorites-section").waitFor();
    const legFavText = await v8LegacyPage.locator(".pbc-favorites-section").innerText();
    assert.doesNotMatch(legFavText, /启动后接入|上线后接入|允许使用中继|停止自动/);
    assert.match(legFavText, /自动恢复/);
    await v8LegacyPage.locator(".nav-item").nth(3).click();
    await v8LegacyPage.getByRole("button", { name: "设置", exact: true }).click();
    await v8LegacyPage.getByRole("button", { name: "测试连通性" }).click();
    await v8LegacyPage.getByRole("button", { name: "测试连通性" }).waitFor({ state: "hidden" });
    assert.deepEqual(v8LegacyErrors, []);
    await v8LegacyPage.close();
    console.log("PASS v0.8.0 automation 4-switches, unified center, batch confirm, notifications, 2s hotplug, relay test & update check");

    /* 0.8.0 Ubuntu 无 USB 总线环境回归：Agent 保持已连接、只读报错不误导为写入不确定、统一设备中心仍显示其他健康来源 */
    const v8NoBusPage = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v8NoBusErrors = [];
    v8NoBusPage.setDefaultTimeout(8500);
    v8NoBusPage.on("pageerror", e => { v8NoBusErrors.push(e.message); console.log(e.message); });
    await v8NoBusPage.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v8NoBusPage.addInitScript(() => {
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "0.8.0",
            arch: "x86_64", osVersion: "24.04", secureAgent: true, sdkOnly: false, roleSetup: true,
            resident: true, trayActive: true, platform: "LINUX",
            addresses: ["192.168.88.20"], hostTool: false, clientTool: true,
            endpoint: "unix:///run/user/1000/lendusb.sock"
          };
        }
        const { command } = args;
        switch (command) {
          case "DEVICE_LIST":
            throw { code: "TRANSPORT_UNAVAILABLE", message: "无法读取 Linux USB 总线。", retryable: true, detailId: "tauri-agent-3459f661" };
          case "PORT_LIST":
            return [];
          case "RECOVERY_LIST":
            return [];
          case "DISCOVER_HOSTS":
            return [];
          case "DEVICE_CENTER":
            return {
              favorites: [{
                key: "f".repeat(64), host: "192.168.88.21", busid: "2-1",
                name: "ESP32-S3 Serial", vidPid: "303a:1001",
                autoRecover: false, autoEligible: true, state: "saved",
                onStartup: false, onOnline: false, allowRelay: false,
                automation: "off", reason: "", retryInMs: null
              }],
              sessions: []
            };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return { endpoint: null, registered: false, inviteExpiresAtMs: null, computers: [] };
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "nobus" };
        }
      }};
    });
    await v8NoBusPage.goto("http://portbridge.test/");
    await v8NoBusPage.locator(".error-banner").waitFor();
    /* 1. 侧栏必须保持「本地 Agent 已连接」，不得因 USB 总线枚举失败误报断连 */
    assert.match(await v8NoBusPage.locator(".sidebar-footer").innerText(), /本地 Agent 已连接/);
    assert.doesNotMatch(await v8NoBusPage.locator(".sidebar-footer").innerText(), /未连接 Agent/);
    /* 2. 只读错误不得误导为「系统命令可能已经生效…不要直接重试写入」 */
    const busErrText = await v8NoBusPage.locator(".error-banner").innerText();
    assert.match(busErrText, /无法读取 Linux USB 总线/);
    assert.match(busErrText, /USB 总线/);
    assert.match(busErrText, /运行状态/);
    assert.doesNotMatch(busErrText, /系统命令可能已经生效/);
    assert.doesNotMatch(busErrText, /不要直接重试写入/);
    if (process.env.PB_SCREENSHOTS) {
      await v8NoBusPage.waitForTimeout(200);
      await v8NoBusPage.screenshot({ path: path.join(process.env.PB_SCREENSHOTS, "qa-v80-linux-nobus-share.png"), fullPage: true });
    }
    /* 3. 统一设备中心本机列表失败时仍展示收藏等健康来源并说明失败来源 */
    await v8NoBusPage.locator(".nav-item").nth(2).click();
    await v8NoBusPage.getByRole("button", { name: "统一设备中心" }).click();
    await v8NoBusPage.getByLabel("部分设备来源读取失败").waitFor();
    const centerNoBusText = await v8NoBusPage.locator(".pba-stack").innerText();
    assert.match(centerNoBusText, /无法读取本机 USB 设备列表/);
    assert.match(centerNoBusText, /ESP32-S3 Serial/);
    if (process.env.PB_SCREENSHOTS) {
      await v8NoBusPage.waitForTimeout(200);
      await v8NoBusPage.screenshot({ path: path.join(process.env.PB_SCREENSHOTS, "qa-v80-linux-nobus-center.png"), fullPage: true });
    }
    assert.deepEqual(v8NoBusErrors, []);
    await v8NoBusPage.close();
    console.log("PASS v0.8.0 Linux no-USB-bus regression: Agent connected, read-only hint, center keeps healthy sources");

    /* =====================================================================
     * 0.9.0 后台系统服务与无人值守自动共享受控 IPC 回归
     * 覆盖：Windows 未安装管理员命令引导、Linux 普通用户命令引导、
     * 已安装但停止态（可打开页面、不误导规则已删除、启动服务）、
     * 运行中服务模式（退出不中断提示、确认开启/关闭规则、blocked 禁用、
     * 重启/停止二次确认）、900×620 / 390×844 / 深色零溢出、旧版 UNSUPPORTED 静默回退。
     * ===================================================================== */
    const snapV9 = async (pg, name) => {
      if (!process.env.PB_SCREENSHOTS) return;
      await pg.waitForTimeout(220);
      await pg.screenshot({ path: path.join(process.env.PB_SCREENSHOTS, `qa-v90-${name}.png`), fullPage: true });
    };

    const v9Page = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v9Errors = [];
    v9Page.setDefaultTimeout(8500);
    v9Page.on("pageerror", e => { v9Errors.push(e.message); console.log(e.message); });
    await v9Page.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v9Page.addInitScript(() => {
      const ID_RULE = "a".repeat(64);
      const ID_CAND = "b".repeat(64);
      const ID_BLOCK = "c".repeat(64);
      const state = {
        mode: "uninstalled",
        running: false,
        managed: false,
        autoStart: false,
        reasonText: "",
        rules: [
          { id: ID_RULE, busid: "7-2", vidPid: "1a86:55d3", name: "ESP32-S3 Serial", state: "shared", reason: "" }
        ],
        candidates: [
          { id: ID_CAND, busid: "3-1", vidPid: "045e:028e", name: "Xbox 360 Controller", state: "available", reason: "" },
          { id: ID_BLOCK, busid: "4-1", vidPid: "0781:5581", name: "SanDisk USB 大容量存储", state: "blocked", reason: "存储设备不支持无人值守自动共享" }
        ]
      };
      window.v9State = state;
      window.v9Calls = [];
      /** 每次按当前安装和运行状态生成快照，防止测试用例通过共享数组绕过服务回读。 */
      const buildSnap = () => {
        if (state.mode === "uninstalled") {
          return {
            supported: true, installed: false, running: false, managed: false, autoStart: false,
            version: "", reason: "", rules: [], candidates: []
          };
        }
        return {
          supported: true, installed: true, running: state.running, managed: state.managed,
          autoStart: state.autoStart, version: "0.9.0",
          reason: state.running ? "" : state.reasonText,
          rules: state.running ? state.rules.map(r => ({ ...r })) : [],
          candidates: state.running ? state.candidates.map(c => ({ ...c })) : []
        };
      };
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          if (state.mode === "installed" && !state.running) {
            throw {
              code: "SERVICE_UNAVAILABLE",
              message: state.reasonText || "后台服务已停止",
              retryable: true,
              detailId: "v9-stopped"
            };
          }
          return {
            connected: true, protocolVersion: 1, appVersion: "0.9.0",
            arch: "x86_64", osVersion: "11", secureAgent: true, sdkOnly: false, roleSetup: false,
            resident: true, trayActive: true, platform: "WINDOWS",
            addresses: ["192.168.88.10"], hostTool: true, clientTool: true,
            endpoint: "pipe://lendusb-v9-mock"
          };
        }
        const { command, payload } = args;
        window.v9Calls.push({ command, payload });
        switch (command) {
          case "DEVICE_LIST": return [];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "DEVICE_CENTER": return { favorites: [], sessions: [] };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return { endpoint: null, registered: false, inviteExpiresAtMs: null, computers: [] };
          case "DIAGNOSE":
            return [{ id: "network", label: "局域网", state: "ok", detail: "检测到 1 个私网 IPv4 地址。" }];
          case "SERVICE_STATUS":
            return buildSnap();
          case "SERVICE_CONTROL":
            if (payload.action === "start" || payload.action === "restart") {
              state.running = true;
              state.managed = true;
            } else if (payload.action === "stop") {
              state.running = false;
              state.managed = false;
            }
            return buildSnap();
          case "SET_UNATTENDED":
            if (payload.enabled) {
              const cand = state.candidates.find(c => c.id === payload.id);
              if (cand) {
                state.candidates = state.candidates.filter(c => c.id !== payload.id);
                state.rules.push({ ...cand, state: "shared", reason: "" });
              }
            } else {
              const rule = state.rules.find(r => r.id === payload.id);
              if (rule) {
                state.rules = state.rules.filter(r => r.id !== payload.id);
                state.candidates.unshift({ ...rule, state: "available", reason: "" });
              }
            }
            return buildSnap();
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "v9" };
        }
      }};
    });
    await v9Page.goto("http://portbridge.test/");
    await v9Page.locator(".nav-item").nth(4).click();
    await v9Page.locator(".pbsv-panel").waitFor();

    /* 1. Windows 未安装引导 */
    const winInstallText = await v9Page.locator(".pbsv-panel").innerText();
    assert.match(winInstallText, /\.\\lendusb\.exe service install/);
    assert.match(winInstallText, /完整退出桌面/);
    assert.match(winInstallText, /重新配对/);
    assert.match(winInstallText, /管理员/);
    assert.match(winInstallText, /下方命令/);
    assert.doesNotMatch(winInstallText, /上方命令/);
    await snapV9(v9Page, "win-uninstalled");

    /* 2. 已安装但明确停止态：仍可打开页面、不误导规则已删除，可启动服务并同步 Agent 状态 */
    await v9Page.evaluate(() => {
      window.v9State.mode = "installed";
      window.v9State.running = false;
      window.v9State.managed = true;
      window.v9State.autoStart = true;
      window.v9State.reasonText = "";
    });
    await v9Page.getByRole("button", { name: "刷新服务状态" }).click();
    await v9Page.waitForFunction(() => document.querySelector(".pbsv-panel")?.innerText.includes("已停止"));
    assert.match(await v9Page.locator(".pbsv-panel").innerText(), /不代表已配置的自动共享规则被删除/);
    await snapV9(v9Page, "stopped");

    await v9Page.getByRole("button", { name: "启动服务" }).click();
    await v9Page.waitForFunction(() => document.querySelector(".pbsv-panel")?.innerText.includes("运行中"));
    await v9Page.waitForFunction(() => document.querySelector(".sidebar-footer")?.innerText.includes("本地 Agent 已连接"));
    assert.match(await v9Page.locator(".sidebar-footer").innerText(), /服务模式：退出不中断共享/);

    /* 3. 开启自动共享（确认框）、blocked 禁用、关闭自动共享 */
    const blockBtn = v9Page.locator(".pbsv-row").filter({ hasText: "SanDisk USB 大容量存储" }).getByRole("button", { name: "开启自动共享" });
    assert.equal(await blockBtn.isDisabled(), true);
    await v9Page.locator(".pbsv-row").filter({ hasText: "Xbox 360 Controller" }).getByRole("button", { name: "开启自动共享" }).click();
    await v9Page.locator("dialog[open]").waitFor();
    assert.match(await v9Page.locator("dialog[open]").innerText(), /不会自动批准新连接/);
    await v9Page.locator("dialog[open]").getByRole("button", { name: "开启自动共享" }).click();
    await v9Page.waitForFunction(() => document.querySelector('[aria-label="已配置的自动共享规则"]')?.innerText.includes("Xbox 360 Controller"));
    await snapV9(v9Page, "running-managed");

    /* 900x620、390x844 与深色主题零横向溢出 */
    for (const [width, height] of [[900, 620], [390, 844]]) {
      await v9Page.setViewportSize({ width, height });
      await v9Page.waitForTimeout(220);
      assert(await v9Page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await snapV9(v9Page, String(width));
    }
    await v9Page.setViewportSize({ width: 1220, height: 760 });
    await v9Page.locator(".topbar-right button").first().click();
    await v9Page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assert.equal(await v9Page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
    await snapV9(v9Page, "dark");

    await v9Page.locator('[aria-label="已配置的自动共享规则"] .pbsv-row').filter({ hasText: "Xbox 360 Controller" }).getByRole("button", { name: "关闭自动共享" }).click();
    await v9Page.waitForFunction(() => !document.querySelector('[aria-label="已配置的自动共享规则"]')?.innerText.includes("Xbox 360 Controller"));

    /* 4. 重启与停止服务须经明确二次确认 */
    await v9Page.getByRole("button", { name: "重启服务" }).click();
    await v9Page.locator("dialog[open]").waitFor();
    assert.match(await v9Page.locator("dialog[open]").innerText(), /短暂中断当前共享与连接/);
    await v9Page.locator("dialog[open]").getByRole("button", { name: "重启服务" }).click();
    await v9Page.waitForFunction(() => document.querySelector(".pbsv-panel")?.innerText.includes("已重启后台系统服务"));

    await v9Page.getByRole("button", { name: "停止服务" }).click();
    await v9Page.locator("dialog[open]").waitFor();
    assert.match(await v9Page.locator("dialog[open]").innerText(), /中断当前通过该服务建立的共享与连接/);
    await v9Page.locator("dialog[open]").getByRole("button", { name: "停止服务" }).click();
    await v9Page.waitForFunction(() => document.querySelector(".pbsv-panel")?.innerText.includes("已停止后台系统服务"));
    await v9Page.waitForFunction(() => document.querySelector(".sidebar-footer")?.innerText.includes("未连接 Agent"));
    assert.deepEqual(v9Errors, []);
    await v9Page.close();

    /* Linux 未安装普通用户安装指引 */
    const v9LinuxPage = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v9LinuxErrors = [];
    v9LinuxPage.setDefaultTimeout(8500);
    v9LinuxPage.on("pageerror", e => { v9LinuxErrors.push(e.message); console.log(e.message); });
    await v9LinuxPage.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v9LinuxPage.addInitScript(() => {
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "0.9.0",
            arch: "x86_64", osVersion: "24.04", secureAgent: true, sdkOnly: false, roleSetup: true,
            resident: true, trayActive: true, platform: "LINUX",
            addresses: ["192.168.88.20"], hostTool: true, clientTool: true,
            endpoint: "unix:///run/user/1000/lendusb.sock"
          };
        }
        const { command } = args;
        switch (command) {
          case "DEVICE_LIST": return [];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "DEVICE_CENTER": return { favorites: [], sessions: [] };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return { endpoint: null, registered: false, inviteExpiresAtMs: null, computers: [] };
          case "DIAGNOSE":
            return [{ id: "network", label: "局域网", state: "ok", detail: "检测到 1 个私网 IPv4 地址。" }];
          case "SERVICE_STATUS":
            return {
              supported: true, installed: false, running: false, managed: false, autoStart: false,
              version: "", reason: "", rules: [], candidates: []
            };
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "v9l" };
        }
      }};
    });
    await v9LinuxPage.goto("http://portbridge.test/");
    await v9LinuxPage.locator(".nav-item").nth(4).click();
    await v9LinuxPage.locator(".pbsv-panel").waitFor();
    const linInstallText = await v9LinuxPage.locator(".pbsv-panel").innerText();
    assert.match(linInstallText, /lendusb service install/);
    assert.match(linInstallText, /普通用户/);
    assert.match(linInstallText, /下方命令/);
    assert.doesNotMatch(linInstallText, /上方命令/);
    assert.doesNotMatch(linInstallText, /sudo lendusb/);
    await snapV9(v9LinuxPage, "linux-uninstalled");
    assert.deepEqual(v9LinuxErrors, []);
    await v9LinuxPage.close();

    /* Linux 独立前台服务实例（running=true managed=true installed=false autoStart=false）：
     * 覆盖 shot-ux9-status.png 与 shot-ux9-home.png / shot-ux9-status-down.png 修复要点。 */
    const v9StandalonePage = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v9StandaloneErrors = [];
    v9StandalonePage.setDefaultTimeout(8500);
    v9StandalonePage.on("pageerror", e => { v9StandaloneErrors.push(e.message); console.log(e.message); });
    await v9StandalonePage.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v9StandalonePage.addInitScript(() => {
      const ID_RULE = "1".repeat(64);
      const ID_CAND = "2".repeat(64);
      const st = {
        rules: [{ id: ID_RULE, busid: "7-2", vidPid: "1a86:55d3", name: "ESP32-S3 Serial", state: "shared", reason: "" }],
        candidates: [{ id: ID_CAND, busid: "3-1", vidPid: "045e:028e", name: "Xbox 360 Controller", state: "available", reason: "" }]
      };
      /** 独立服务没有开机登记，但仍须提供规则及候选设备。 */
      const snap = () => ({
        supported: true, installed: false, running: true, managed: true, autoStart: false,
        version: "0.9.0", reason: "安全监听或端口隔离尚未就绪。",
        rules: st.rules.map(r => ({ ...r })),
        candidates: st.candidates.map(c => ({ ...c }))
      });
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "0.9.0",
            arch: "x86_64", osVersion: "24.04", secureAgent: true, sdkOnly: false, roleSetup: true,
            resident: true, trayActive: true, platform: "LINUX",
            addresses: ["192.168.88.20"], hostTool: true, clientTool: true,
            endpoint: "unix:///run/user/1000/lendusb-standalone-service/control.sock"
          };
        }
        const { command, payload } = args;
        switch (command) {
          case "DEVICE_LIST": return [];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "DEVICE_CENTER": return { favorites: [], sessions: [] };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: false, listening: false, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return { endpoint: null, registered: false, inviteExpiresAtMs: null, computers: [] };
          case "DIAGNOSE":
            return [{ id: "network", label: "局域网", state: "ok", detail: "检测到 1 个私网 IPv4 地址。" }];
          case "SERVICE_STATUS": return snap();
          case "SET_UNATTENDED":
            if (payload.enabled) {
              const cand = st.candidates.find(c => c.id === payload.id);
              if (cand) {
                st.candidates = st.candidates.filter(c => c.id !== payload.id);
                st.rules.push({ ...cand, state: "shared", reason: "" });
              }
            } else {
              const rule = st.rules.find(r => r.id === payload.id);
              if (rule) {
                st.rules = st.rules.filter(r => r.id !== payload.id);
                st.candidates.unshift({ ...rule, state: "available", reason: "" });
              }
            }
            return snap();
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "v9s" };
        }
      }};
    });
    await v9StandalonePage.goto("http://portbridge.test/");
    await v9StandalonePage.waitForFunction(() => document.querySelector(".sidebar-footer")?.innerText.includes("服务模式：退出不中断共享"));
    /* 首页共享提示与安全管理设置页退出语义必须与服务状态一致。 */
    const homeNoticeText = await v9StandalonePage.locator(".quickstart-summary .notice-box").innerText();
    assert.match(homeNoticeText, /退出桌面不会中断共享/);
    assert.doesNotMatch(homeNoticeText, /退出会结束加密隧道/);

    await v9StandalonePage.locator(".nav-item").nth(3).click();
    await v9StandalonePage.getByRole("button", { name: "设置" }).click();
    await v9StandalonePage.waitForFunction(() => document.querySelector(".pbs-stack")?.innerText.includes("退出说明"));
    const secExitText = await v9StandalonePage.locator(".pbs-stack").innerText();
    assert.match(secExitText, /退出桌面不会中断共享/);
    assert.doesNotMatch(secExitText, /退出会结束加密隧道/);

    await v9StandalonePage.locator(".nav-item").nth(4).click();
    await v9StandalonePage.locator(".pbsv-panel").waitFor();
    const standText = await v9StandalonePage.locator(".pbsv-panel").innerText();
    assert.match(standText, /独立服务运行中/);
    assert.match(standText, /未注册开机服务/);
    assert.match(standText, /安全监听或端口隔离尚未就绪/);
    assert.doesNotMatch(standText, /lendusb service install/);
    assert.doesNotMatch(standText, /保持桌面模式/);
    assert.doesNotMatch(standText, /未安装/);
    assert.equal(await v9StandalonePage.getByRole("button", { name: /启动服务|重启服务|停止服务/ }).count(), 0);
    await snapV9(v9StandalonePage, "standalone");

    /* 独立前台实例仍可操作规则与候选。 */
    await v9StandalonePage.locator('[aria-label="可开启自动共享的设备候选"] .pbsv-row').filter({ hasText: "Xbox 360 Controller" }).getByRole("button", { name: "开启自动共享" }).click();
    await v9StandalonePage.locator("dialog[open]").getByRole("button", { name: "开启自动共享" }).click();
    await v9StandalonePage.waitForFunction(() => document.querySelector('[aria-label="已配置的自动共享规则"]')?.innerText.includes("Xbox 360 Controller"));

    /* 滚动顶栏使用实底背景，避免透出下方正文。 */
    const topbarBg = await v9StandalonePage.evaluate(() => {
      const el = document.querySelector(".topbar");
      const st = getComputedStyle(el);
      return { bg: st.backgroundColor, bf: st.backdropFilter || st.webkitBackdropFilter || "none" };
    });
    assert.match(topbarBg.bg, /^rgb\(\d+, \d+, \d+\)$/);
    assert.equal(topbarBg.bf, "none");
    await v9StandalonePage.evaluate(() => window.scrollTo(0, 600));
    await snapV9(v9StandalonePage, "standalone-scroll");

    /* 390px 状态页长端点换行零溢出且不被容器裁切。 */
    await v9StandalonePage.setViewportSize({ width: 390, height: 844 });
    await v9StandalonePage.waitForTimeout(220);
    const endpointWrap = await v9StandalonePage.evaluate(() => {
      const rows = Array.from(document.querySelectorAll(".live-app .policy-row"));
      const agentRow = rows.find((el) => el.textContent?.includes("本地 Agent"));
      const val = agentRow?.querySelector("span.mono");
      const rect = val?.getBoundingClientRect();
      const rowRect = agentRow?.getBoundingClientRect();
      return {
        scrollOk: document.documentElement.scrollWidth <= innerWidth + 1,
        valRight: rect?.right ?? 0,
        rowRight: rowRect?.right ?? 0,
        innerWidth: window.innerWidth,
        whiteSpace: val ? getComputedStyle(val).whiteSpace : ""
      };
    });
    assert.equal(endpointWrap.scrollOk, true);
    assert.notEqual(endpointWrap.whiteSpace, "nowrap");
    assert(endpointWrap.valRight <= endpointWrap.rowRight + 1 && endpointWrap.valRight <= endpointWrap.innerWidth + 1);
    await snapV9(v9StandalonePage, "standalone-390");
    assert.deepEqual(v9StandaloneErrors, []);
    await v9StandalonePage.close();

    /* 冷启动服务不可达（STATUS 报 SERVICE_UNAVAILABLE、status 为空）：
     * 仍可走本机 SERVICE_STATUS 直达「运行状态」、不误断言「已停止」，并可刷新后启动恢复。 */
    const v9ColdPage = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v9ColdErrors = [];
    v9ColdPage.setDefaultTimeout(8500);
    v9ColdPage.on("pageerror", e => { v9ColdErrors.push(e.message); console.log(e.message); });
    await v9ColdPage.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v9ColdPage.addInitScript(() => {
      const st = {
        running: false,
        reason: "后台服务未响应。请检查服务、当前账户权限和版本，Windows 请以管理员身份管理。"
      };
      window.v9ColdState = st;
      /** 冷启动时保留服务登记，只有恢复通信后才能读取设备规则。 */
      const snap = () => ({
        supported: true, installed: true, running: st.running, managed: true, autoStart: true,
        version: st.running ? "0.9.0" : "",
        reason: st.running ? "" : st.reason,
        rules: st.running ? [{ id: "3".repeat(64), busid: "2-1", vidPid: "1a86:55d3", name: "CH343 Serial", state: "shared", reason: "" }] : [],
        candidates: []
      });
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          if (!st.running) {
            throw {
              code: "SERVICE_UNAVAILABLE",
              message: st.reason,
              retryable: true,
              detailId: "cold-svc-01"
            };
          }
          return {
            connected: true, protocolVersion: 1, appVersion: "0.9.0",
            arch: "x86_64", osVersion: "11", secureAgent: true, sdkOnly: false, roleSetup: false,
            resident: true, trayActive: true, platform: "WINDOWS",
            addresses: ["192.168.88.10"], hostTool: true, clientTool: true,
            endpoint: "pipe://lendusb-v9-cold"
          };
        }
        const { command, payload } = args;
        switch (command) {
          case "SERVICE_STATUS": return snap();
          case "SERVICE_CONTROL":
            if (payload.action === "start") {
              st.running = true;
            }
            return snap();
          case "DIAGNOSE":
            return [{ id: "network", label: "局域网", state: "ok", detail: "检测到 1 个私网 IPv4 地址。" }];
          case "DEVICE_LIST": return [];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "DEVICE_CENTER": return { favorites: [], sessions: [] };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return { endpoint: null, registered: false, inviteExpiresAtMs: null, computers: [] };
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "v9c" };
        }
      }};
    });
    await v9ColdPage.goto("http://portbridge.test/");
    await v9ColdPage.locator(".pbsv-panel").waitFor();
    const coldText = await v9ColdPage.locator(".pbsv-panel").innerText();
    assert.match(coldText, /未响应/);
    assert.doesNotMatch(coldText, /已停止/);
    assert.doesNotMatch(await v9ColdPage.locator(".pbsv-meta-line").innerText(), /退出桌面不中断/);
    const coldFooter = await v9ColdPage.locator(".sidebar-footer").innerText();
    assert.match(coldFooter, /未连接 Agent/);
    assert.doesNotMatch(coldFooter, /退出会结束加密隧道/);
    assert.doesNotMatch(coldFooter, /退出不中断共享/);
    await snapV9(v9ColdPage, "coldstart-unavailable");

    /* 权限提示也不得断言已停止。 */
    await v9ColdPage.evaluate(() => {
      window.v9ColdState.reason = "当前用户无权限访问后台服务";
    });
    await v9ColdPage.getByRole("button", { name: "刷新服务状态" }).click();
    await v9ColdPage.waitForFunction(() => document.querySelector(".pbsv-panel")?.innerText.includes("权限受限"));
    assert.doesNotMatch(await v9ColdPage.locator(".pbsv-panel").innerText(), /已停止/);

    /* 点击启动服务后自动重新握手 Agent、清除错误横幅并显示诊断与本机环境详情。 */
    await v9ColdPage.getByRole("button", { name: "启动服务" }).click();
    await v9ColdPage.waitForFunction(() => document.querySelector(".pbsv-panel")?.innerText.includes("运行中"));
    await v9ColdPage.waitForFunction(() => document.querySelector(".sidebar-footer")?.innerText.includes("本地 Agent 已连接"));
    assert.equal(await v9ColdPage.locator(".error-banner").count(), 0);
    assert.match(await v9ColdPage.locator(".status-stack").innerText(), /本机环境详情/);
    await snapV9(v9ColdPage, "coldstart-recovered");
    assert.deepEqual(v9ColdErrors, []);
    await v9ColdPage.close();

    /* 旧版 Agent 无 0.9 命令（UNSUPPORTED）静默隐藏无误报 */
    const v9LegacyPage = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v9LegacyErrors = [];
    v9LegacyPage.setDefaultTimeout(8500);
    v9LegacyPage.on("pageerror", e => { v9LegacyErrors.push(e.message); console.log(e.message); });
    await v9LegacyPage.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v9LegacyPage.addInitScript(() => {
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "0.8.0",
            arch: "x86_64", osVersion: "11", secureAgent: true, sdkOnly: false, roleSetup: false,
            resident: true, trayActive: true, platform: "WINDOWS",
            addresses: ["192.168.88.10"], hostTool: true, clientTool: true,
            endpoint: "pipe://lendusb-v8-old"
          };
        }
        const { command } = args;
        switch (command) {
          case "DEVICE_LIST": return [];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "DEVICE_CENTER": return { favorites: [], sessions: [] };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return { endpoint: null, registered: false, inviteExpiresAtMs: null, computers: [] };
          case "SERVICE_STATUS":
            throw { code: "UNSUPPORTED", message: "unknown command SERVICE_STATUS", retryable: false, detailId: "old-v8" };
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "old-v8" };
        }
      }};
    });
    await v9LegacyPage.goto("http://portbridge.test/");
    await v9LegacyPage.locator(".nav-item").nth(4).click();
    await v9LegacyPage.waitForTimeout(250);
    assert.equal(await v9LegacyPage.locator(".pbsv-panel").count(), 0);
    assert.equal(await v9LegacyPage.locator(".error-banner").count(), 0);
    assert.deepEqual(v9LegacyErrors, []);
    await v9LegacyPage.close();
    console.log("PASS v0.9.0 background service, install guides, unattended rules, confirmations & legacy fallback");

    /* =====================================================================
     * 1.0.0-rc.1 关于 / 本地更新检查与发布签名双门禁受控 IPC 回归
     * 验证候选版本清晰标识、1.0.0 稳定版高于 1.0.0-rc.1、仅 verified=true && signature=valid
     * 显示「发布签名已验证」与说明，其余状态/旧端缺省均不可误读为可信。
     * ===================================================================== */
    const v10ShotDir = process.env.PB_V10_SCREENSHOTS || process.env.PB_SCREENSHOTS;
    const snapV10 = async (pg, name) => {
      if (!v10ShotDir) return;
      await pg.waitForTimeout(220);
      await pg.screenshot({ path: path.join(v10ShotDir, `qa-v10-${name}.png`), fullPage: true });
    };
    const v10Page = await browser.newPage({ viewport: { width: 1220, height: 760 } });
    const v10Errors = [];
    v10Page.setDefaultTimeout(8500);
    v10Page.on("pageerror", e => { v10Errors.push(e.message); console.log(e.message); });
    await v10Page.route("**/*", route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname !== "portbridge.test" || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
    });
    await v10Page.addInitScript(() => {
      window.v10Update = null;
      window.v10UpdateCalls = [];
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        if (cmd === "agent_ipc_status") {
          return {
            connected: true, protocolVersion: 1, appVersion: "1.0.0-rc.1",
            arch: "x86_64", osVersion: "11", secureAgent: true, sdkOnly: false, roleSetup: false,
            resident: true, trayActive: true, platform: "WINDOWS",
            addresses: ["192.168.88.10"], hostTool: true, clientTool: true,
            endpoint: "pipe://lendusb-v10-mock"
          };
        }
        const { command, payload } = args;
        switch (command) {
          case "DEVICE_LIST": return [];
          case "PORT_LIST": return [];
          case "RECOVERY_LIST": return [];
          case "DISCOVER_HOSTS": return [];
          case "DEVICE_CENTER": return { favorites: [], sessions: [] };
          case "SECURITY_STATUS":
            return {
              fingerprint: "0".repeat(64), guarded: true, listening: true, paused: false, autostart: false,
              peers: [], pairing: [], pairingExpiresAtMs: {}, codeHost: null, codeExpiresAtMs: null,
              pending: [], active: [], events: []
            };
          case "RELAY_STATUS":
            return { endpoint: null, registered: false, inviteExpiresAtMs: null, computers: [] };
          case "SERVICE_STATUS":
            return {
              supported: true, installed: false, running: false, managed: false, autoStart: false,
              version: "", reason: "", rules: [], candidates: []
            };
          case "CHECK_UPDATE":
            window.v10UpdateCalls.push(payload);
            return window.v10Update;
          default:
            throw { code: "UNSUPPORTED", message: "unexpected " + command, retryable: false, detailId: "v10" };
        }
      }};
    });
    await v10Page.goto("http://portbridge.test/");
    await v10Page.getByRole("button", { name: "关于 LendUSB" }).click();
    await v10Page.locator(".pb-about[open]").waitFor();
    const aboutHeadText = await v10Page.locator(".pb-about-title").innerText();
    assert.match(aboutHeadText, /v1\.0\.0-rc\.1/);
    assert.match(aboutHeadText, /候选版本/);
    assert.match(await v10Page.locator(".pb-candidate-banner").innerText(), /发布候选版本/);

    const runUpdateCase = async (mockValue) => {
      await v10Page.evaluate((val) => { window.v10Update = val; }, mockValue);
      await v10Page.getByRole("button", { name: "检查本地更新" }).click();
      await v10Page.waitForTimeout(180);
      return await v10Page.locator(".pba-update-box").innerText();
    };

    /* 1. verified=true && signature="valid" 且 1.0.0 > 1.0.0-rc.1 */
    const validText = await runUpdateCase({
      version: "1.0.0",
      filename: "LendUSB-1.0.0-setup.exe",
      verified: true,
      signature: "valid",
      notes: "首个正式版稳定发布"
    });
    assert.match(validText, /发现较新安装包 v1\.0\.0/);
    assert.match(validText, /发布签名已验证/);
    assert.match(validText, /首个正式版稳定发布/);
    assert.match(validText, /不联网下载/);
    assert.match(validText, /不自动安装/);
    assert.match(validText, /手动决定/);
    await snapV10(v10Page, "about-valid");

    /* 900x620、390x844 与深色主题零横向溢出 */
    await v10Page.setViewportSize({ width: 900, height: 620 });
    await v10Page.waitForTimeout(150);
    assert(await v10Page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await v10Page.setViewportSize({ width: 390, height: 844 });
    await v10Page.waitForTimeout(200);
    assert(await v10Page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await snapV10(v10Page, "about-390");
    await v10Page.setViewportSize({ width: 1220, height: 760 });
    await v10Page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await snapV10(v10Page, "about-dark");
    await v10Page.evaluate(() => { document.documentElement.dataset.theme = "light"; });

    /* 2. signature="invalid" 绝不显示已验证或说明，警示勿安装 */
    const invalidText = await runUpdateCase({
      version: "1.0.0",
      filename: "LendUSB-1.0.0-setup.exe",
      verified: true,
      signature: "invalid",
      notes: "篡改说明禁止展示"
    });
    assert.match(invalidText, /校验未通过，请勿安装/);
    assert.doesNotMatch(invalidText, /已验证/);
    assert.doesNotMatch(invalidText, /篡改说明禁止展示/);
    await snapV10(v10Page, "about-invalid");

    /* 3. signature="missing" */
    const missingText = await runUpdateCase({
      version: "1.0.0",
      filename: "LendUSB-1.0.0-setup.exe",
      verified: true,
      signature: "missing",
      notes: "缺失签名禁止展示"
    });
    assert.match(missingText, /未找到发布签名/);
    assert.match(missingText, /未验证签名/);
    assert.doesNotMatch(missingText, /已验证/);
    assert.doesNotMatch(missingText, /缺失签名禁止展示/);
    await snapV10(v10Page, "about-missing");

    /* 4. signature="unconfigured" */
    const uncfgText = await runUpdateCase({
      version: "1.0.0",
      filename: "LendUSB-1.0.0-setup.exe",
      verified: true,
      signature: "unconfigured",
      notes: "未配公钥禁止展示"
    });
    assert.match(uncfgText, /未配置发布公钥/);
    assert.doesNotMatch(uncfgText, /已验证/);
    assert.doesNotMatch(uncfgText, /未配公钥禁止展示/);

    /* 5. 旧端缺省 signature 字段 */
    const legacyFieldText = await runUpdateCase({
      version: "1.0.0",
      filename: "LendUSB-1.0.0-setup.exe",
      verified: true,
      notes: "旧端缺省禁止展示"
    });
    assert.match(legacyFieldText, /未找到发布签名/);
    assert.doesNotMatch(legacyFieldText, /已验证/);
    assert.doesNotMatch(legacyFieldText, /旧端缺省禁止展示/);

    /* 6. verified=false 即使 signature="valid" 也视为校验失败 */
    const badDigestText = await runUpdateCase({
      version: "1.0.0",
      filename: "LendUSB-1.0.0-setup.exe",
      verified: false,
      signature: "valid",
      notes: "摘要失败禁止展示"
    });
    assert.match(badDigestText, /校验未通过/);
    assert.match(badDigestText, /请勿安装/);
    assert.doesNotMatch(badDigestText, /已验证/);
    assert.doesNotMatch(badDigestText, /摘要失败禁止展示/);

    /* 7. 同版 1.0.0-rc.1 不提示发现较新安装包，但双通仍显示已验证 */
    const sameRcText = await runUpdateCase({
      version: "1.0.0-rc.1",
      filename: "LendUSB-1.0.0-rc.1-setup.exe",
      verified: true,
      signature: "valid",
      notes: "当前候选包说明"
    });
    assert.doesNotMatch(sameRcText, /发现较新安装包/);
    assert.match(sameRcText, /发布签名已验证/);
    assert.match(sameRcText, /当前候选包说明/);

    /* 8. 无安装包返回 null */
    const nullText = await runUpdateCase(null);
    assert.match(nullText, /未在系统下载目录发现可用的更新安装包/);
    assert.match(nullText, /不联网更新/);

    const calls = await v10Page.evaluate(() => window.v10UpdateCalls);
    assert(calls.every((p) => p && Object.keys(p).length === 0));
    assert.deepEqual(v10Errors, []);
    await v10Page.close();
    console.log("PASS v1.0.0-rc.1 about candidate label, semver RC<stable, signature dual-gate & offline hints");
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
