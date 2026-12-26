/*!
 * 用户级 DPAPI 密封。临时文件只写密文，先刷盘再同目录原子移动，禁止原地截断。
 */
use super::invalid;
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
    Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH},
};

/** 目的标签并非口令；隔离两类 DPAPI 密文，禁止互换。 */
pub(super) const KEY: &[u8] = b"PortBridge/4/identity/v1";
pub(super) const STATE: &[u8] = b"PortBridge/4/state/v1";
const MAX_SIZE: usize = 2 * 1024 * 1024;

/** 不接受相对路径，拒绝因配置缺失而回落到当前程序目录。 */
pub(super) fn directory() -> io::Result<PathBuf> {
    /* SCM 不保证为服务设置用户环境变量，固定使用系统配置目录，避免继承交互账户路径。 */
    if crate::agent::service::serving() {
        return crate::agent::guard::system_directory()
            .map(|system| system.join(r"config\systemprofile\AppData\Local\PortBridge\secure-v1"))
            .ok_or_else(|| invalid(()));
    }
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| invalid(()))?;
    Ok(base.join("PortBridge").join("secure-v1"))
}

/** 传给 Win32 的输入由 Rust 保持存活，DPAPI 输出由 LocalFree 释放。禁止系统交互界面。 */
fn protect(data: &[u8], purpose: &[u8], encrypt: bool) -> io::Result<Vec<u8>> {
    if data.is_empty() || data.len() > MAX_SIZE + 65536 {
        return Err(invalid(()));
    }
    let blob = |x: &[u8]| CRYPT_INTEGER_BLOB {
        cbData: x.len() as u32,
        pbData: x.as_ptr().cast_mut(),
    };
    let input = blob(data);
    let label = blob(purpose);
    let mut out = CRYPT_INTEGER_BLOB::default();
    /* DPAPI 只读输入；仅使用当前用户凭据，不使用本机范围的保护标志。 */
    let ok = unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                null(),
                &label,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &label,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        }
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    if out.pbData.is_null() {
        return Err(invalid(()));
    }
    /* 输出缓冲区在复制前归系统所有，复制后立即清除解密结果并释放。 */
    unsafe {
        let bytes = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let result = bytes.to_vec();
        if !encrypt {
            bytes.fill(0)
        }
        LocalFree(out.pbData.cast());
        Ok(result)
    }
}

/** 文件受损和权限错误都显式上报；限制读取长度，避免异常文件导致内存耗尽。 */
pub(super) fn read_sealed(path: &Path, purpose: &[u8]) -> io::Result<Option<Vec<u8>>> {
    let file = match File::open(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    let mut stored = Vec::new();
    file.take((MAX_SIZE + 65537) as u64)
        .read_to_end(&mut stored)?;
    let result = protect(&stored, purpose, false)?;
    if result.is_empty() || result.len() > MAX_SIZE {
        return Err(invalid(()));
    }
    Ok(Some(result))
}

/** 文件名由固定路径和随机后缀产生；创建新身份时绝不覆盖已存在的密钥。 */
pub(super) fn write_sealed(
    path: &Path,
    purpose: &[u8],
    data: &[u8],
    replace: bool,
) -> io::Result<()> {
    if data.len() > MAX_SIZE {
        return Err(invalid(()));
    }
    let encrypted = protect(data, purpose, true)?;
    let parent = path.parent().ok_or_else(|| invalid(()))?;
    fs::create_dir_all(parent)?;
    let temporary = parent.join(format!(
        "new-{:016x}.tmp",
        getrandom::u64().map_err(invalid)?
    ));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temporary)?;
    let result = (|| {
        file.write_all(&encrypted)?;
        file.sync_all()?;
        drop(file);
        let wide = |name: &OsStr| name.encode_wide().chain([0]).collect::<Vec<_>>();
        let src = wide(temporary.as_os_str());
        let dst = wide(path.as_os_str());
        let flags = MOVEFILE_WRITE_THROUGH
            | if replace {
                MOVEFILE_REPLACE_EXISTING
            } else {
                0
            };
        /* 两个零终止路径在 Win32 调用期间均有效，失败时原文件仍可使用。 */
        if unsafe { MoveFileExW(src.as_ptr(), dst.as_ptr(), flags) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}
