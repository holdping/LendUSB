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
        if (cmd==="agent_ipc_status") return {connected:true, protocolVersion:1, platform:"WINDOWS",addresses:["192.168.88.12"],hostTool:true,clientTool:true,endpoint:"stdio://usbbridge-agent"};
        const {command,payload}=args;
        window.calls.push(command);
        switch(command){
        case "DEVICE_LIST": return window.devices;
        case "DISCOVER_HOSTS":
          if(window.scanning) throw {detailId:"sim",code:"DRIVER_BUSY",message:"扫描冲突"};
          window.scanning=true;
          await new Promise(done => setTimeout(done,850));
          window.scanning=false;
          return [{name:"Windows 电脑",host}];
        case "REMOTE_LIST":
          if(payload.host!==host) throw Error("host");
          if(window.down)throw {detailId:"sim", code:"TRANSPORT_UNAVAILABLE",message:"连接中断"};
          return [{...device,state:"remote"}];
        case "CLAIM":
          if(payload.host!==host || payload.id!==device.id)throw Error("wrong target");
          window.ports = [{host,busid:device.busid,port:1}];
          return window.ports;
        case "PORT_LIST": return window.ports;
        case "DIAGNOSE": return ["network","host","client","access"].map((id,i)=>({id,label:["局域网","本机设备","接入端口","当前权限"][i],state:i===3?"warn":"ok", detail:i===3?"当前为普通权限。":"已完成只读检查。"}));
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
    await page.locator(".pbv2-host-row").click();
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
    const reads=await count("REMOTE_LIST");
    await page.waitForTimeout(5200);
    assert.equal(await count("REMOTE_LIST"),reads);
    assert.equal(await count("CLAIM"),0);
    await page.locator("dialog .btn-primary").click();
    await button("断开连接").waitFor();
    await page.evaluate(()=>window.ports=[]);
    await page.getByText("当前尚未接入远程设备").waitFor();
    assert.equal(await count("CLAIM"),1);
    assert.equal(await count("RELEASE"),0);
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
    await button("一键诊断").click();
    await page.getByText("当前为普通权限。").waitFor();
    await snap("diagnose");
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
    await page.locator(".pbv2-recent-row .pbv2-btn-danger-link").click();
    assert.equal(await page.locator(".pbv2-recent-row").count(),0);
    /* 删除最后一条来源记录后，旧历史不能恢复显示。查找失败不能继续显示已连接的来源。 */
    if(await page.locator(".recent-host-chip").count()) findings.push("address resurrected");
    await page.evaluate(()=>window.down=true);
    await page.locator(".pbv2-host-row").click();
    await page.locator(".error-banner").waitFor();
    if((await page.locator(".quickstart-summary").innerText()).includes("192.168.88.21")) findings.push("failed host as source");
    await page.evaluate(()=>window.down=false);
    await button("立即刷新").click();
    await page.locator(".live-row").first().waitFor();
    assert.equal(await count("CLAIM"),0);
    assert.deepEqual(findings,[]);
    console.log("PASS diagnosis, narrow viewport, history removal, page switch and retry");
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
