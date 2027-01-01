//! Starts a language server that may run no other program.
//!
//! Opening a file must not run a program that a project supplies, and Craidd
//! does not try to foresee what clangd might start. With Landlock only
//! the server's own file and its ELF loader may be executed, by it or by
//! anything it starts, whatever the project says. The limit is set between
//! fork and exec and cannot be lifted. Where it cannot be set, the server is
//! not started.
use std::ffi::OsString;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStringExt;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

// linux/landlock.h; the numbers are the same on every architecture.
const ACCESS_FS_EXECUTE: u64 = 1;
const RULE_PATH_BENEATH: libc::c_int = 1;
#[repr(C)]
struct RulesetAttr { handled_access_fs: u64 }
#[repr(C, packed)]
struct PathBeneathAttr { allowed_access: u64, parent_fd: i32 }

const PT_INTERP: u32 = 3;

fn unsupported(why: String) -> io::Error { io::Error::new(io::ErrorKind::Unsupported, why) }

/// The loader a 64-bit ELF program names, or `None` when it needs none. A
/// script is an error: it would have to run other programs.
fn loader(program: &Path) -> io::Result<Option<PathBuf>> {
    let not_a_program = || unsupported(format!("{} is a script or not a 64-bit Linux program, and Craidd lets this server run no other program. Choose the program itself in File → Preferences → Toolchain", program.display()));
    let mut file = File::open(program)?;
    let mut header = [0u8; 64];
    file.read_exact(&mut header).map_err(|_| not_a_program())?;
    // 64-bit, in this machine's byte order.
    let order = if cfg!(target_endian = "little") { 1 } else { 2 };
    if &header[..4] != b"\x7fELF" || header[4] != 2 || header[5] != order { return Err(not_a_program()); }
    let long = |bytes: &[u8], at: usize| u64::from_ne_bytes(bytes[at..at + 8].try_into().unwrap());
    let short = |at: usize| u16::from_ne_bytes(header[at..at + 2].try_into().unwrap());
    let (table, size, count) = (long(&header, 32), short(54), short(56));
    if size < 56 { return Err(not_a_program()); }
    for index in 0..u64::from(count) {
        let mut entry = [0u8; 56];
        file.seek(SeekFrom::Start(table.saturating_add(index * u64::from(size))))?;
        file.read_exact(&mut entry)?;
        if u32::from_ne_bytes(entry[..4].try_into().unwrap()) != PT_INTERP { continue; }
        let length = long(&entry, 32);
        if length > libc::PATH_MAX as u64 { return Err(not_a_program()); }
        file.seek(SeekFrom::Start(long(&entry, 8)))?;
        let mut name = vec![0; length as usize];
        file.read_exact(&mut name)?;
        name.truncate(name.iter().position(|b| *b == 0).unwrap_or(name.len()));
        return Ok(Some(PathBuf::from(OsString::from_vec(name))));
    }
    Ok(None)
}

/// A Landlock ruleset under which only `files` may be executed.
fn only(files: &[PathBuf]) -> io::Result<OwnedFd> {
    let attr = RulesetAttr { handled_access_fs: ACCESS_FS_EXECUTE };
    let fd = unsafe { libc::syscall(libc::SYS_landlock_create_ruleset, &attr, size_of::<RulesetAttr>(), 0) };
    if fd < 0 {
        return Err(unsupported(format!("this system cannot stop it from running other programs (Landlock: {}). Craidd needs Linux 5.13 or later with Landlock turned on", io::Error::last_os_error())));
    }
    let ruleset = unsafe { OwnedFd::from_raw_fd(fd as i32) };
    for file in files {
        let open = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_PATH).open(file)?;
        let rule = PathBeneathAttr { allowed_access: ACCESS_FS_EXECUTE, parent_fd: open.as_raw_fd() };
        if unsafe { libc::syscall(libc::SYS_landlock_add_rule, ruleset.as_raw_fd(), RULE_PATH_BENEATH, &rule, 0) } != 0 { return Err(io::Error::last_os_error()); }
    }
    Ok(ruleset)
}

/// Makes `command`, which runs `program`, unable to start any other program.
pub(crate) fn to_itself(command: &mut Command, program: &Path) -> io::Result<()> {
    let mut files = vec![program.to_path_buf()];
    files.extend(loader(program)?);
    let ruleset = only(&files)?;
    // Only system calls: this runs between fork and exec.
    unsafe { command.pre_exec(move || {
        if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0
            || libc::syscall(libc::SYS_landlock_restrict_self, ruleset.as_raw_fd(), 0) != 0 { return Err(io::Error::last_os_error()); }
        Ok(())
    }); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(script: &str, confined: bool) -> std::process::Output {
        let program = Path::new("/bin/sh");
        let mut command = Command::new(program);
        command.args(["-c", script]);
        if confined { to_itself(&mut command, program).unwrap(); }
        command.output().unwrap()
    }

    #[test]
    fn a_confined_program_works_but_starts_no_other() {
        let script = "echo began; /usr/bin/env true && echo ran; (/usr/bin/env true) && echo ran; echo ended";
        assert_eq!(String::from_utf8_lossy(&shell(script, false).stdout), "began\nran\nran\nended\n", "the check can see a program run");
        assert_eq!(String::from_utf8_lossy(&shell(script, true).stdout), "began\nended\n");
    }

    #[test]
    fn a_script_is_refused_with_what_to_do() {
        let path = std::env::temp_dir().join(format!("craidd-confine-script-{}", std::process::id()));
        std::fs::write(&path, format!("#!/bin/sh\n{}", "# a wrapper\n".repeat(20))).unwrap();
        let error = to_itself(&mut Command::new(&path), &path).unwrap_err().to_string();
        let _ = std::fs::remove_file(&path);
        assert!(error.contains("script") && error.contains("Toolchain"), "{error}");
        assert!(to_itself(&mut Command::new("/no/such"), Path::new("/no/such")).is_err());
    }
}
