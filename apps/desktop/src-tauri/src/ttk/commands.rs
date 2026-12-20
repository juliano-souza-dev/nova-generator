// Tauri command facade. Each feature owns its command handlers and implementation.
pub mod ai_edit;
pub mod export;
pub mod media;
pub mod sounds;
pub mod transcription;

pub use export::{check_ffmpeg, export_timeline};
pub use media::{
    download_youtube, get_project_asset_path, import_media_files,
    inspect_youtube, list_project_assets, load_ttk_timeline, open_project,
    save_ttk_timeline, ttk_create_project, ttk_delete_project, ttk_list_projects,
    prepare_youtube_cache, trim_youtube_cache,
};
pub use sounds::{
    delete_global_sound, get_global_sound_path, import_global_sound, list_global_sounds,
};
pub use transcription::{check_local_asr, install_local_asr, transcribe_media};
pub use sounds::GlobalSound;
