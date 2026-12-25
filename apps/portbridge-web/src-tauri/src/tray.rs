/*!
 * Windows 用户会话托盘。只有图标和菜单均创建成功才拦截主窗口关闭请求。
 */
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0},
    System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE},
};

/** 托盘只承载意图，菜单行必须区分两个来源的同型号设备。 */
fn shortcuts(view: &serde_json::Value) -> Vec<(String, String)> {
    let mut seen = std::collections::BTreeSet::new();
    let mut rows = Vec::new();
    for (group, action, label) in [
        ("sessions", "disconnect", "断开"),
        ("favorites", "connect", "接入"),
    ] {
        for item in view[group].as_array().into_iter().flatten() {
            let Some(key) = item["key"].as_str() else {
                continue;
            };
            if !valid_key(key) || !seen.insert(key) || item["state"] == "recovering" {
                continue;
            }
            let Some(name) = item["name"].as_str() else {
                continue;
            };
            /* Windows 菜单将 & 解释为助记键，忽略控制字符和双向覆盖符。 */
            let clean: String = name
                .chars()
                .filter(|c| {
                    !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                })
                .take(28)
                .collect();
            let host = item["host"].as_str().unwrap_or_default();
            let bus = item["busid"].as_str().unwrap_or_default();
            if rows.len() == 8 {
                rows.push(("more".into(), "更多设备请打开主窗口…".into()));
                return rows;
            }
            rows.push((
                format!("{action}:{key}"),
                format!("{label} {}  ·  {host} / {bus}", clean.replace('&', "&&")),
            ));
        }
    }
    rows
}

/** 菜单和事件均只允许 Agent 生成的小写摘要。 */
fn valid_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/** 重建时保留打开、暂停和退出入口。只在设备或操作改变时替换菜单。 */
fn device_menu(
    app: &tauri::AppHandle,
    rows: &[(String, String)],
) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let open = MenuItem::with_id(app, "show", "打开 PortBridge", true, None::<&str>)?;
    menu.append(&open)?;
    if !rows.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    for (id, label) in rows {
        menu.append(&MenuItem::with_id(
            app,
            id.as_str(),
            label,
            true,
            None::<&str>,
        )?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "pause",
        "紧急暂停全部安全共享",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "exit",
        "退出 PortBridge",
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/** 即使登录后主窗口保持隐藏，托盘也能读取收藏。仅查询常驻内存快照，不枚举驱动。 */
fn follow(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut previous = Vec::new();
        while let Some(tray) = app.tray_by_id("portbridge") {
            if let Ok(view) = crate::agent::call("DEVICE_CENTER".into(), serde_json::json!({})) {
                let next = shortcuts(&view);
                if next != previous
                    && device_menu(&app, &next)
                        .and_then(|m| tray.set_menu(Some(m)))
                        .is_ok()
                {
                    previous = next;
                }
            }
            std::thread::sleep(std::time::Duration::from_secs(5));
        }
    });
}

/** 对同一键优先断开现有会话，不再提供重复接入入口。 */
#[test]
fn tray_intents_are_unique_and_bound() {
    let key = "a".repeat(64);
    let item = serde_json::json!({"key":key,"name":"A&B","host":"192.168.88.21","busid":"7-2"});
    let other =
        serde_json::json!({"key":"b".repeat(64),"name":"A&B","host":"192.168.88.42","busid":"7-2"});
    let items = shortcuts(&serde_json::json!({"sessions":[item],"favorites":[item,other]}));
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].0, format!("disconnect:{key}"));
    assert!(items[0].1.contains("A&&B"));
    assert!(items[1].1.contains("192.168.88.42"));
    let many: Vec<_> = (0..16)
        .map(|i| serde_json::json!({"key":format!("{i:064x}"),"name":"手柄"}))
        .collect();
    let menu = shortcuts(&serde_json::json!({"favorites":many}));
    assert_eq!(menu.len(), 9);
    assert_eq!(menu[8].0, "more");
    assert!(
        shortcuts(&serde_json::json!({"sessions":[{"key":"F".repeat(64),"name":"无效"}]}))
            .is_empty()
    );
}

/** 会话内只有第一个桌面进程持有唤醒事件。事件不传参数，不能触发任何 USB 操作。 */
pub(super) enum Activation {
    Primary(OwnedHandle),
    Restored,
    Unavailable,
}

/** 创建自动复位事件，二次启动只通知已有窗口。系统拒绝创建事件时仍允许打开应用。 */
pub(super) fn activate() -> Activation {
    let name: Vec<u16> = r"Local\io.usbbridge.portbridge.show"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    /* 事件不继承到 Agent。成功时立即接管句柄，在第二次启动返回或监听线程退出时关闭。 */
    unsafe {
        let event = CreateEventW(std::ptr::null(), 0, 0, name.as_ptr());
        if event.is_null() {
            return Activation::Unavailable;
        }
        let existing = GetLastError() == ERROR_ALREADY_EXISTS;
        let handle = OwnedHandle::from_raw_handle(event);
        if existing {
            return if SetEvent(event) != 0 {
                Activation::Restored
            } else {
                Activation::Unavailable
            };
        }
        Activation::Primary(handle)
    }
}

/** 等待信号时不轮询、不占用 UI 线程，托盘创建失败也能恢复主窗口。 */
pub(super) fn listen(app: tauri::AppHandle, signal: Activation) {
    if let Activation::Primary(handle) = signal {
        std::thread::spawn(move || {
            /* 线程独占事件句柄，等待过程中不会被其它线程关闭。 */
            while unsafe { WaitForSingleObject(handle.as_raw_handle(), INFINITE) } == WAIT_OBJECT_0
            {
                restore(&app);
            }
        });
    }
}

/** 从最小化或隐藏状态恢复现有窗口，避免重复启动发现监听器。 */
fn restore(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

/** 左键还原，右键可显式退出。设备写入尚未完成时先展示操作进度。 */
pub(super) fn install(app: &tauri::App, window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let menu = device_menu(app.handle(), &[])?;
    let Some(icon) = app.default_window_icon().cloned() else {
        return Err(tauri::Error::AssetNotFound("icon".into()));
    };
    TrayIconBuilder::with_id("portbridge")
        .icon(icon)
        .tooltip(concat!(
            "PortBridge v",
            env!("CARGO_PKG_VERSION"),
            " · 后台运行中"
        ))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" | "more" => restore(app),
            "pause" => {
                /* 不阻塞托盘线程。操作后显示主窗口，便于核对结果或手动恢复。 */
                let app = app.clone();
                std::thread::spawn(move || {
                    let _ = crate::agent::call(
                        "PAUSE_SHARING".into(),
                        serde_json::json!({"paused":true}),
                    );
                    restore(&app);
                });
            }
            "exit" => {
                if let Ok(_idle) = crate::AGENT_LOCK.try_read() {
                    crate::agent::shutdown(app.clone())
                } else {
                    restore(app)
                }
            }
            id => {
                /* 即使菜单尚未刷新，窗口也必须按键重新核对设备与端口。 */
                if let Some((action, key)) = id.split_once(':') {
                    if matches!(action, "connect" | "disconnect") && valid_key(key) {
                        restore(app);
                        let _ = app.emit(
                            "portbridge-device",
                            serde_json::json!({"key":key,"action":action}),
                        );
                    }
                }
            }
        })
        .build(app)?;
    follow(app.handle().clone());
    let main = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if main.hide().is_ok() {
                api.prevent_close();
            }
        }
    });
    Ok(())
}
