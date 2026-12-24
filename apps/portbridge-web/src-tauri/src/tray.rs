/*!
 * Windows 用户会话托盘。只有图标和菜单均创建成功才拦截主窗口关闭请求。
 */
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0},
    System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE},
};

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
    let open = MenuItem::with_id(app, "show", "打开 PortBridge", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "退出 PortBridge", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "紧急暂停全部安全共享", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &pause, &exit])?;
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
            "show" => restore(app),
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
            _ => {}
        })
        .build(app)?;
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
