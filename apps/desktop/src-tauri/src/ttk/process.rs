use std::{ffi::OsStr, process::Command};

/// Creates a child process without opening a separate console window on Windows.
/// stdout and stderr remain available to the caller for progress and diagnostics.
/// Delega pro helper central (`crate::process`) — CREATE_NO_WINDOW mora num
/// lugar só, pra nenhum spawn novo nascer sem a flag.
pub fn hidden_command(program: impl AsRef<OsStr>) -> Command {
    crate::process::hidden_command(program)
}
