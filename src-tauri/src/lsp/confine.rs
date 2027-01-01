//! Starts a language server that may run no other program and change no files
//! but its own.
//!
//! Opening a file must not run a program that a project supplies or change a
//! file outside it, and Craidd does not try to foresee what clangd might do.
//! The kernel holds the server to this, whatever the project says:
//! - Landlock: only the server's own file and its ELF loader may be executed.
//!   Files may be made, changed, renamed or deleted only in a private folder
//!   made for this session and in the server's index folder.
//! - seccomp: it may start threads but no process, so the loader cannot be
//!   used to run something else either.
//!
//! The limits are set between fork and exec and cannot be lifted. Where they
//! cannot be set, the server is not started. Landlock does not cover a file's
//! mode, owner and times.
use std::ffi::{CStr, CString, OsStr, OsString};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStringExt;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

// linux/landlock.h; the numbers are the same on every architecture.
const EXECUTE: u64 = 1;
const WRITE_FILE: u64 = 1 << 1;
const REMOVE_DIR: u64 = 1 << 4;
const REMOVE_FILE: u64 = 1 << 5;
const MAKE_DIR: u64 = 1 << 7;
const MAKE_REG: u64 = 1 << 8;
const MAKE_SYM: u64 = 1 << 12;
const TRUNCATE: u64 = 1 << 14;
/// Everything that changes files: the above, and making devices, sockets and
/// pipes (6, 9 to 11) and moving or linking between folders (13).
const CHANGES: u64 = WRITE_FILE | (0b111_1111_1111 << 4);
/// The first version that covers truncating, in Linux 6.2.
const LANDLOCK_NEEDED: libc::c_long = 3;
const GET_VERSION: u32 = 1;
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

/// A folder only this session's server uses: its temporary files and caches.
/// Removed when dropped. Its name holds Craidd's process id.
pub(crate) struct PrivateFolder(PathBuf);
const PRIVATE: &str = "craidd-language-server-";

/// Removes the private folders of the Craidds that `of` picks by process id.
fn remove_private_folders(of: impl Fn(u32) -> bool) {
    let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else { return };
    for entry in entries.flatten() {
        let owner = entry.file_name().to_str().and_then(|name| name.strip_prefix(PRIVATE)?.split_once('-')?.0.parse().ok());
        // `file_type` does not follow links, and neither does the removal.
        if owner.is_some_and(&of) && entry.file_type().is_ok_and(|kind| kind.is_dir()) { let _ = std::fs::remove_dir_all(entry.path()); }
    }
}

/// On exit, once every server has ended.
pub(crate) fn clean_up() { remove_private_folders(|owner| owner == std::process::id()); }

impl PrivateFolder {
    fn new() -> io::Result<Self> {
        // Left by a Craidd that was killed.
        remove_private_folders(|owner| !Path::new("/proc").join(owner.to_string()).exists());
        let mut name = CString::new(std::env::temp_dir().join(format!("{PRIVATE}{}-XXXXXX", std::process::id())).into_os_string().into_vec())?.into_bytes_with_nul();
        if unsafe { libc::mkdtemp(name.as_mut_ptr().cast()) }.is_null() { return Err(io::Error::last_os_error()); }
        name.pop();
        Ok(Self(PathBuf::from(OsString::from_vec(name))))
    }
}

impl Drop for PrivateFolder { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }

fn open_path(path: &Path) -> io::Result<OwnedFd> { Ok(std::fs::OpenOptions::new().read(true).custom_flags(libc::O_PATH).open(path)?.into()) }

/// The real folder `base/.cache/clangd/index`, made if missing.
fn index_folder(base: &Path) -> io::Result<OwnedFd> {
    let mut at = open_path(base)?;
    for name in [c".cache", c"clangd", c"index"] { at = real_folder(&at, name)?; }
    Ok(at)
}

fn real_folder(parent: &OwnedFd, name: &CStr) -> io::Result<OwnedFd> {
    if unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o755) } != 0 {
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::AlreadyExists { return Err(error); }
    }
    let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), libc::O_PATH | libc::O_NOFOLLOW | libc::O_DIRECTORY | libc::O_CLOEXEC) };
    if fd < 0 { return Err(io::Error::last_os_error()); }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn ruleset() -> io::Result<OwnedFd> {
    let needs = |why: String| unsupported(format!("this system cannot keep it from running programs and changing files ({why}). Craidd needs Linux 6.2 or later with Landlock turned on"));
    let version = unsafe { libc::syscall(libc::SYS_landlock_create_ruleset, std::ptr::null::<RulesetAttr>(), 0usize, GET_VERSION) };
    if version < 0 { return Err(needs(format!("Landlock: {}", io::Error::last_os_error()))); }
    if version < LANDLOCK_NEEDED { return Err(needs(format!("Landlock version {version}"))); }
    let attr = RulesetAttr { handled_access_fs: EXECUTE | CHANGES };
    let fd = unsafe { libc::syscall(libc::SYS_landlock_create_ruleset, &attr, size_of::<RulesetAttr>(), 0u32) };
    if fd < 0 { return Err(needs(format!("Landlock: {}", io::Error::last_os_error()))); }
    Ok(unsafe { OwnedFd::from_raw_fd(fd as i32) })
}

fn allow(ruleset: &OwnedFd, place: &OwnedFd, access: u64) -> io::Result<()> {
    let rule = PathBeneathAttr { allowed_access: access, parent_fd: place.as_raw_fd() };
    if unsafe { libc::syscall(libc::SYS_landlock_add_rule, ruleset.as_raw_fd(), RULE_PATH_BENEATH, &rule, 0u32) } != 0 { return Err(io::Error::last_os_error()); }
    Ok(())
}

/// Lets a process start threads and nothing else. `clone3` hides its flags
/// from a filter, so it is reported as missing and the C library uses `clone`.
fn threads_only() -> io::Result<Vec<libc::sock_filter>> {
    let arch: u32 = if cfg!(target_arch = "x86_64") { 0xC000_003E } else if cfg!(target_arch = "aarch64") { 0xC000_00B7 }
        else { return Err(unsupported("Craidd cannot limit it on this kind of processor".into())); };
    let op = |code: u32, k: u32, jt: u8, jf: u8| libc::sock_filter { code: code as u16, jt, jf, k };
    let load = |at: u32| op(libc::BPF_LD | libc::BPF_W | libc::BPF_ABS, at, 0, 0);
    let answer = |value: u32| op(libc::BPF_RET | libc::BPF_K, value, 0, 0);
    let refuse = |errno: i32| answer(libc::SECCOMP_RET_ERRNO | errno as u32);
    // `skip_unless` passes over the next instruction when the value is not `k`.
    let skip_unless = |k: u32| op(libc::BPF_JMP | libc::BPF_JEQ | libc::BPF_K, k, 0, 1);
    let mut filter = vec![
        load(4), op(libc::BPF_JMP | libc::BPF_JEQ | libc::BPF_K, arch, 1, 0), refuse(libc::EPERM),
        load(0), skip_unless(libc::SYS_clone3 as u32), refuse(libc::ENOSYS),
    ];
    #[cfg(target_arch = "x86_64")]
    filter.extend([
        skip_unless(libc::SYS_fork as u32), refuse(libc::EPERM),
        skip_unless(libc::SYS_vfork as u32), refuse(libc::EPERM),
        // The x32 numbers name the same calls again.
        op(libc::BPF_JMP | libc::BPF_JGE | libc::BPF_K, 0x4000_0000, 0, 1), refuse(libc::EPERM),
    ]);
    filter.extend([
        op(libc::BPF_JMP | libc::BPF_JEQ | libc::BPF_K, libc::SYS_clone as u32, 0, 3),
        load(16), op(libc::BPF_JMP | libc::BPF_JSET | libc::BPF_K, libc::CLONE_THREAD as u32, 1, 0), refuse(libc::EPERM),
        answer(libc::SECCOMP_RET_ALLOW),
    ]);
    Ok(filter)
}

/// Limits `command`, which runs `program`, to itself. `index` is the folder
/// whose `.cache/clangd/index` it may write. Keep the result until it ended.
pub(crate) fn to_itself(command: &mut Command, program: &Path, index: Option<&Path>) -> io::Result<PrivateFolder> {
    let ruleset = ruleset()?;
    allow(&ruleset, &open_path(program)?, EXECUTE)?;
    if let Some(loader) = loader(program)? { allow(&ruleset, &open_path(&loader)?, EXECUTE)?; }
    let private = PrivateFolder::new()?;
    let changes = WRITE_FILE | TRUNCATE | REMOVE_FILE | MAKE_REG | MAKE_DIR;
    allow(&ruleset, &open_path(&private.0)?, changes | REMOVE_DIR | MAKE_SYM)?;
    // Without it the server keeps its index in memory.
    if let Some(Ok(index)) = index.map(index_folder) { allow(&ruleset, &index, changes)?; }
    let modules = private.0.join("modules");
    for (name, value) in [("TMPDIR", private.0.as_os_str()), ("XDG_CACHE_HOME", private.0.as_os_str()), ("CLANG_MODULE_CACHE_PATH", modules.as_os_str())] as [(&str, &OsStr); 3] { command.env(name, value); }
    let filter = threads_only()?;
    // Only system calls: this runs between fork and exec.
    unsafe { command.pre_exec(move || {
        let program = libc::sock_fprog { len: filter.len() as u16, filter: filter.as_ptr().cast_mut() };
        if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0
            || libc::syscall(libc::SYS_landlock_restrict_self, ruleset.as_raw_fd(), 0u32) != 0
            || libc::prctl(libc::PR_SET_SECCOMP, libc::SECCOMP_MODE_FILTER, &program) != 0 { return Err(io::Error::last_os_error()); }
        Ok(())
    }); }
    Ok(private)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Drop for Dir { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    fn dir(name: &str) -> Dir {
        let path = std::env::temp_dir().join(format!("craidd-confine-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Dir(path)
    }

    fn run(program: &str, args: &[&str], confined: bool, index: Option<&Path>) -> String {
        let mut command = Command::new(program);
        command.args(args);
        let _private = confined.then(|| to_itself(&mut command, Path::new(program), index).unwrap());
        String::from_utf8_lossy(&command.output().unwrap().stdout).into_owned()
    }

    #[test]
    fn a_confined_program_runs_no_other_and_starts_no_process() {
        let loader = loader(Path::new("/bin/sh")).unwrap().unwrap();
        for (what, script) in [("in its place", "echo began; exec /usr/bin/env echo ran".to_string()), ("as a child", "echo began; /usr/bin/env echo ran; :".into()),
            ("a copy of itself", "echo began; (echo ran); :".into()), ("through the loader", format!("echo began; {} /usr/bin/env echo ran; :", loader.display()))] {
            assert_eq!(run("/bin/sh", &["-c", &script], false, None), "began\nran\n", "the check can see it: {what}");
            assert_eq!(run("/bin/sh", &["-c", &script], true, None), "began\n", "{what}");
        }
    }

    #[test]
    fn a_confined_program_changes_files_only_in_its_private_folder_and_its_index() {
        let at = dir("writes");
        let (base, mine) = (at.0.join("project"), at.0.join("mine"));
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(&mine, "mine").unwrap();
        let script = format!("for f in '{0}' '{0}.new' '{1}/new' '{1}/.cache/new' '{1}/.cache/clangd/index/a' \"$TMPDIR/a\" \"$XDG_CACHE_HOME/b\"; do echo x >> \"$f\" && echo ok || echo no; done; echo \"$TMPDIR\"", mine.display(), base.display());
        let said = run("/bin/sh", &["-c", &script], true, Some(&base));
        let said: Vec<&str> = said.lines().collect();
        assert_eq!(said[..7], ["no", "no", "no", "no", "ok", "ok", "ok"]);
        assert!(!Path::new(said[7]).exists(), "the private folder goes with the session");
        let (path, other) = (mine.display().to_string(), at.0.join("other").display().to_string());
        for (program, args) in [("/usr/bin/rm", vec!["-f", &path]), ("/usr/bin/mv", vec![&path, &other]), ("/usr/bin/truncate", vec!["-s0", &path]), ("/usr/bin/ln", vec![&path, &other]),
            ("/usr/bin/ln", vec!["-s", &path, &other]), ("/usr/bin/mkdir", vec![&other]), ("/usr/bin/mkfifo", vec![&other])] {
            run(program, &args, true, Some(&base));
            assert_eq!(std::fs::read_to_string(&mine).unwrap(), "mine", "{program}");
            assert!(std::fs::symlink_metadata(&other).is_err(), "{program}");
        }
    }

    #[test]
    fn a_script_is_refused_with_what_to_do() {
        let at = dir("script");
        let path = at.0.join("clangd");
        std::fs::write(&path, format!("#!/bin/sh\n{}", "# a wrapper\n".repeat(20))).unwrap();
        let error = to_itself(&mut Command::new(&path), &path, None).err().unwrap().to_string();
        assert!(error.contains("script") && error.contains("Toolchain"), "{error}");
        assert!(to_itself(&mut Command::new("/no/such"), Path::new("/no/such"), None).is_err());
    }
}
