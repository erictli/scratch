use anyhow::Result;
use base64::Engine;
use notify::{Config, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tantivy::collector::TopDocs;
use tantivy::query::QueryParser;
use tantivy::schema::*;
use tantivy::{doc, Index, IndexReader, IndexWriter, ReloadPolicy};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl};
use tauri::webview::WebviewWindowBuilder;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tokio::fs;
use tokio::io::AsyncWriteExt;

mod git;

// Note metadata for list display
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteMetadata {
    pub id: String,
    pub title: String,
    pub preview: String,
    pub modified: i64,
    pub created: i64,
    #[serde(rename = "folderId")]
    pub folder_id: String,
    #[serde(rename = "folderName")]
    pub folder_name: String,
    #[serde(rename = "folderPath")]
    pub folder_path: String,
    #[serde(rename = "relPath")]
    pub rel_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CliStatus {
    pub supported: bool,
    pub installed: bool,
    pub path: Option<String>,
}

// Full note content
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub content: String,
    pub path: String,
    pub modified: i64,
}

// Theme color customization
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ThemeColors {
    pub bg: Option<String>,
    pub bg_secondary: Option<String>,
    pub bg_muted: Option<String>,
    pub bg_emphasis: Option<String>,
    pub text: Option<String>,
    pub text_muted: Option<String>,
    pub text_inverse: Option<String>,
    pub border: Option<String>,
    pub accent: Option<String>,
}

// Theme settings
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeSettings {
    pub mode: String, // "light" | "dark" | "system"
    pub custom_light_colors: Option<ThemeColors>,
    pub custom_dark_colors: Option<ThemeColors>,
}

impl Default for ThemeSettings {
    fn default() -> Self {
        Self {
            mode: "system".to_string(),
            custom_light_colors: None,
            custom_dark_colors: None,
        }
    }
}

// Editor font settings (simplified)
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EditorFontSettings {
    pub base_font_family: Option<String>, // "system-sans" | "serif" | "monospace"
    pub base_font_size: Option<f32>,      // in px, default 16
    pub bold_weight: Option<i32>,         // 600, 700, 800 for headings and bold
    pub line_height: Option<f32>,         // default 1.6
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TextDirection {
    Auto,
    Ltr,
    Rtl,
}

// A linked source folder tracked by Gatuto
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedFolder {
    pub id: String,
    pub name: String,
    pub path: String,
}

// A group of notes inside a project
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGroup {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub note_ids: Vec<String>,
}

// A user-created project for organizing notes across any linked folders
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    #[serde(default)]
    pub note_ids: Vec<String>,
    #[serde(default)]
    pub groups: Vec<ProjectGroup>,
    #[serde(default)]
    pub linked_folder_ids: Vec<String>,
}

// App config (stored in app data directory)
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppConfig {
    pub notes_folder: Option<String>,
    #[serde(default)]
    pub linked_folders: Vec<LinkedFolder>,
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub sidebar_group_by: Option<String>,
    #[serde(default)]
    pub sidebar_sort_by: Option<String>,
    #[serde(default)]
    pub sidebar_sort_dir: Option<String>,
}

// Per-folder settings (stored in .scratch/settings.json within notes folder)
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Settings {
    pub theme: ThemeSettings,
    #[serde(rename = "editorFont")]
    pub editor_font: Option<EditorFontSettings>,
    #[serde(rename = "gitEnabled")]
    pub git_enabled: Option<bool>,
    #[serde(rename = "pinnedNoteIds")]
    pub pinned_note_ids: Option<Vec<String>>,
    #[serde(rename = "textDirection")]
    pub text_direction: Option<TextDirection>,
    #[serde(rename = "editorWidth")]
    pub editor_width: Option<String>,
    #[serde(rename = "defaultNoteName")]
    pub default_note_name: Option<String>,
    #[serde(rename = "interfaceZoom")]
    pub interface_zoom: Option<f32>,
    #[serde(rename = "customEditorWidthPx")]
    pub custom_editor_width_px: Option<u32>,
    /// Custom sidebar width in px; `None` means the default width is used.
    #[serde(rename = "sidebarWidthPx")]
    pub sidebar_width_px: Option<u32>,
    #[serde(rename = "ollamaModel")]
    pub ollama_model: Option<String>,
    #[serde(rename = "foldersEnabled")]
    pub folders_enabled: Option<bool>,
    #[serde(rename = "ignoredPatterns")]
    pub ignored_patterns: Option<Vec<String>>,
    #[serde(rename = "customColorsLight")]
    pub custom_colors_light: Option<std::collections::HashMap<String, String>>,
    #[serde(rename = "customColorsDark")]
    pub custom_colors_dark: Option<std::collections::HashMap<String, String>>,
}

// Search result
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResult {
    pub id: String,
    pub title: String,
    pub preview: String,
    pub modified: i64,
    pub score: f32,
}

// AI execution result
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutionResult {
    pub success: bool,
    pub output: String,
    pub error: Option<String>,
}

// File watcher state
pub struct FileWatcherState {
    #[allow(dead_code)]
    watcher: RecommendedWatcher,
}

// Tantivy search index state
pub struct SearchIndex {
    index: Index,
    reader: IndexReader,
    writer: Mutex<IndexWriter>,
    #[allow(dead_code)]
    schema: Schema,
    id_field: Field,
    title_field: Field,
    content_field: Field,
    modified_field: Field,
}

impl SearchIndex {
    fn new(index_path: &PathBuf) -> Result<Self> {
        // Build schema
        let mut schema_builder = Schema::builder();
        let id_field = schema_builder.add_text_field("id", STRING | STORED);
        let title_field = schema_builder.add_text_field("title", TEXT | STORED);
        let content_field = schema_builder.add_text_field("content", TEXT | STORED);
        let modified_field = schema_builder.add_i64_field("modified", INDEXED | STORED);
        let schema = schema_builder.build();

        // Open existing index if present, otherwise create a new one
        std::fs::create_dir_all(index_path)?;
        let index = Index::open_in_dir(index_path)
            .or_else(|_| Index::create_in_dir(index_path, schema.clone()))?;

        let reader = index
            .reader_builder()
            .reload_policy(ReloadPolicy::OnCommitWithDelay)
            .try_into()?;

        let writer = index.writer(15_000_000)?; // 15MB buffer (Tantivy minimum)

        Ok(Self {
            index,
            reader,
            writer: Mutex::new(writer),
            schema,
            id_field,
            title_field,
            content_field,
            modified_field,
        })
    }

    fn index_note(&self, id: &str, title: &str, content: &str, modified: i64) -> Result<()> {
        let mut writer = self.writer.lock().expect("search writer mutex");

        // Delete existing document with this ID
        let id_term = tantivy::Term::from_field_text(self.id_field, id);
        writer.delete_term(id_term);

        // Add new document
        writer.add_document(doc!(
            self.id_field => id,
            self.title_field => title,
            self.content_field => content,
            self.modified_field => modified,
        ))?;

        writer.commit()?;
        Ok(())
    }

    fn delete_note(&self, id: &str) -> Result<()> {
        let mut writer = self.writer.lock().expect("search writer mutex");
        let id_term = tantivy::Term::from_field_text(self.id_field, id);
        writer.delete_term(id_term);
        writer.commit()?;
        Ok(())
    }

    fn search(&self, query_str: &str, limit: usize) -> Result<Vec<SearchResult>> {
        let searcher = self.reader.searcher();
        let query_parser =
            QueryParser::for_index(&self.index, vec![self.title_field, self.content_field]);

        // Parse query, fall back to prefix query if parsing fails
        let query = query_parser
            .parse_query(query_str)
            .or_else(|_| query_parser.parse_query(&format!("{}*", query_str)))?;

        let top_docs = searcher.search(&query, &TopDocs::with_limit(limit))?;

        let mut results = Vec::with_capacity(top_docs.len());
        for (score, doc_address) in top_docs {
            let doc: TantivyDocument = searcher.doc(doc_address)?;

            let id = doc
                .get_first(self.id_field)
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            let title = doc
                .get_first(self.title_field)
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            let content = doc
                .get_first(self.content_field)
                .and_then(|v| v.as_str())
                .unwrap_or("");

            let modified = doc
                .get_first(self.modified_field)
                .and_then(|v| v.as_i64())
                .unwrap_or(0);

            let preview = generate_preview(content);

            results.push(SearchResult {
                id,
                title,
                preview,
                modified,
                score,
            });
        }

        Ok(results)
    }

    fn rebuild_index(
        &self,
        folders: &[(String, PathBuf, bool)],
        ignored_dirs: &[String],
    ) -> Result<()> {
        let mut writer = self.writer.lock().expect("search writer mutex");
        writer.delete_all_documents()?;

        use walkdir::WalkDir;
        for (folder_id, notes_folder, is_primary) in folders {
            if !notes_folder.exists() {
                continue;
            }
            for entry in WalkDir::new(notes_folder)
                .max_depth(10)
                .into_iter()
                .filter_entry(|e| is_visible_notes_entry(e, ignored_dirs))
                .flatten()
            {
                let file_path = entry.path();
                if !file_path.is_file() {
                    continue;
                }
                if let Some(rel_id) = id_from_abs_path(notes_folder, file_path, ignored_dirs) {
                    let id = make_note_id(folder_id, *is_primary, &rel_id);
                    if let Ok(content) = std::fs::read_to_string(file_path) {
                        let modified = entry
                            .metadata()
                            .ok()
                            .and_then(|m| m.modified().ok())
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(0);

                        let title = extract_title(&content);

                        writer.add_document(doc!(
                            self.id_field => id.as_str(),
                            self.title_field => title,
                            self.content_field => content.as_str(),
                            self.modified_field => modified,
                        ))?;
                    }
                }
            }
        }

        writer.commit()?;
        Ok(())
    }

    /// Incrementally sync the Tantivy index with files across all linked folders.
    /// Only reads and re-indexes files whose modification time changed or that are new,
    /// and deletes entries for removed files. Skips `commit()` if nothing changed.
    fn sync_index(
        &self,
        folders: &[(String, PathBuf, bool)],
        ignored_dirs: &[String],
    ) -> Result<()> {
        let mut indexed: HashMap<String, i64> = HashMap::new();
        {
            let searcher = self.reader.searcher();
            for segment_reader in searcher.segment_readers() {
                if let Ok(store_reader) = segment_reader.get_store_reader(1) {
                    for doc_id in segment_reader.doc_ids_alive() {
                        if let Ok(doc) = store_reader.get::<TantivyDocument>(doc_id) {
                            if let Some(id) = doc.get_first(self.id_field).and_then(|v| v.as_str())
                            {
                                let modified = doc
                                    .get_first(self.modified_field)
                                    .and_then(|v| v.as_i64())
                                    .unwrap_or(0);
                                indexed.insert(id.to_string(), modified);
                            }
                        }
                    }
                }
            }
        }

        let mut seen: HashSet<String> = HashSet::with_capacity(indexed.len());
        let mut to_index: Vec<(String, PathBuf, i64, bool)> = Vec::new();

        use walkdir::WalkDir;
        for (folder_id, notes_folder, is_primary) in folders {
            if !notes_folder.exists() {
                continue;
            }
            for entry in WalkDir::new(notes_folder)
                .max_depth(10)
                .into_iter()
                .filter_entry(|e| is_visible_notes_entry(e, ignored_dirs))
                .flatten()
            {
                let file_path = entry.path();
                if !file_path.is_file() {
                    continue;
                }
                if let Some(rel_id) = id_from_abs_path(notes_folder, file_path, ignored_dirs) {
                    let id = make_note_id(folder_id, *is_primary, &rel_id);
                    let modified = entry
                        .metadata()
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(0);

                    seen.insert(id.clone());
                    match indexed.get(&id) {
                        Some(&indexed_mod) if indexed_mod == modified => {}
                        Some(_) => to_index.push((id, file_path.to_path_buf(), modified, true)),
                        None => to_index.push((id, file_path.to_path_buf(), modified, false)),
                    }
                }
            }
        }

        let to_delete: Vec<String> = indexed
            .keys()
            .filter(|id| !seen.contains(*id))
            .cloned()
            .collect();

        if to_index.is_empty() && to_delete.is_empty() {
            return Ok(());
        }

        let mut writer = self.writer.lock().expect("search writer mutex");
        for id in to_delete {
            writer.delete_term(tantivy::Term::from_field_text(self.id_field, &id));
        }
        for (id, file_path, modified, existed) in to_index {
            if existed {
                writer.delete_term(tantivy::Term::from_field_text(self.id_field, &id));
            }
            if let Ok(content) = std::fs::read_to_string(&file_path) {
                let title = extract_title(&content);
                writer.add_document(doc!(
                    self.id_field => id.as_str(),
                    self.title_field => title,
                    self.content_field => content.as_str(),
                    self.modified_field => modified,
                ))?;
            }
        }
        writer.commit()?;
        Ok(())
    }
}

/// Spawn a background thread to open and sync (or rebuild) the Tantivy search index
/// without blocking app startup or folder switching.
fn spawn_search_index_init(
    app: AppHandle,
    folders: Vec<(String, PathBuf, bool)>,
    ignored_dirs: Vec<String>,
    force_rebuild: bool,
) {
    std::thread::spawn(move || {
        let Ok(index_path) = get_search_index_path(&app) else {
            return;
        };
        let marker_path = index_path.join(".indexed_folders");
        let marker_value = folders
            .iter()
            .map(|(id, p, prim)| format!("{}|{}|{}", id, prim, p.to_string_lossy()))
            .collect::<Vec<_>>()
            .join("\n");
        let same_folders = !force_rebuild
            && std::fs::read_to_string(&marker_path)
                .map(|s| s.trim() == marker_value.trim())
                .unwrap_or(false);

        if let Ok(search_index) = SearchIndex::new(&index_path) {
            let ok = if same_folders {
                search_index.sync_index(&folders, &ignored_dirs).is_ok()
            } else {
                search_index.rebuild_index(&folders, &ignored_dirs).is_ok()
            };
            if ok {
                let _ = std::fs::write(&marker_path, &marker_value);
            }
            if let Some(state) = app.try_state::<AppState>() {
                let mut index = state.search_index.lock().expect("search index mutex");
                *index = Some(search_index);
            }
        }
    });
}

// App state with improved structure
pub struct AppState {
    pub app_config: RwLock<AppConfig>,  // notes_folder path (stored in app data)
    pub settings: RwLock<Settings>,      // per-folder settings (stored in .scratch/)
    pub notes_cache: RwLock<HashMap<String, NoteMetadata>>,
    pub file_watcher: Mutex<Option<FileWatcherState>>,
    pub search_index: Mutex<Option<SearchIndex>>,
    pub debounce_map: Arc<Mutex<HashMap<PathBuf, Instant>>>,
    pub pending_note_id: Mutex<Option<String>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            app_config: RwLock::new(AppConfig::default()),
            settings: RwLock::new(Settings::default()),
            notes_cache: RwLock::new(HashMap::new()),
            file_watcher: Mutex::new(None),
            search_index: Mutex::new(None),
            debounce_map: Arc::new(Mutex::new(HashMap::new())),
            pending_note_id: Mutex::new(None),
        }
    }
}

// Utility: Sanitize filename from title
fn sanitize_filename(title: &str) -> String {
    let sanitized: String = title
        .chars()
        .filter(|c| *c != '\u{00A0}' && *c != '\u{FEFF}')
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            _ => c,
        })
        .collect();

    let trimmed = sanitized.trim();
    if trimmed.is_empty() || is_effectively_empty(trimmed) {
        "Untitled".to_string()
    } else {
        trimmed.to_string()
    }
}

fn ordinal_suffix(day: u32) -> &'static str {
    match (day % 100, day % 10) {
        (11..=13, _) => "th",
        (_, 1) => "st",
        (_, 2) => "nd",
        (_, 3) => "rd",
        _ => "th",
    }
}

/// Expands template tags in a note name template using local timezone
fn expand_note_name_template(template: &str) -> String {
    use chrono::{Datelike, Local};

    let mut result = template.to_string();

    // Get current time in local timezone
    let now = Local::now();

    // Timestamp tag (Unix timestamp)
    result = result.replace("{timestamp}", &now.timestamp().to_string());

    // Date tags
    result = result.replace("{date}", &now.format("%Y-%m-%d").to_string());
    result = result.replace("{year}", &now.format("%Y").to_string());
    result = result.replace("{month}", &now.format("%m").to_string());
    result = result.replace("{day}", &now.format("%d").to_string());

    // Text-based date tags (English, locale-independent)
    result = result.replace("{monthName}", &now.format("%B").to_string());
    result = result.replace("{monthShort}", &now.format("%b").to_string());
    result = result.replace("{weekday}", &now.format("%A").to_string());
    result = result.replace("{weekdayShort}", &now.format("%a").to_string());
    let day_num = now.day();
    result = result.replace(
        "{dayOrdinal}",
        &format!("{}{}", day_num, ordinal_suffix(day_num)),
    );

    // Time tags (use dash instead of colon for filename safety)
    result = result.replace("{time}", &now.format("%H-%M-%S").to_string());

    // Note: {counter} is handled in create_note function

    result
}

/// Extracts a display title from a note ID (filename)
fn extract_title_from_id(id: &str) -> String {
    // Get last path component (filename)
    let filename = id.rsplit('/').next().unwrap_or(id);

    // Convert to display title (replace dashes/underscores with spaces)
    let title = filename.replace(['-', '_'], " ");

    // Title case
    title
        .split_whitespace()
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => first.to_uppercase().to_string() + chars.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

// Utility: Check if a string is effectively empty
fn is_effectively_empty(s: &str) -> bool {
    s.chars()
        .all(|c| c.is_whitespace() || c == '\u{00A0}' || c == '\u{FEFF}')
}

/// Strip YAML frontmatter (leading `---` ... `---` block) from content.
fn strip_frontmatter(content: &str) -> &str {
    let trimmed = content.trim_start();
    if trimmed.starts_with("---") {
        // Find the closing --- (skip the opening line)
        if let Some(rest) = trimmed.strip_prefix("---") {
            if let Some(end) = rest.find("\n---") {
                // Skip past closing --- and the newline after it (handle CRLF)
                let after_close = &rest[end + 4..];
                return after_close
                    .strip_prefix("\r\n")
                    .or_else(|| after_close.strip_prefix('\n'))
                    .unwrap_or(after_close);
            }
        }
    }
    content
}

// Utility: Extract title from markdown content
fn extract_title(content: &str) -> String {
    let body = strip_frontmatter(content);
    for line in body.lines() {
        let trimmed = line.trim();
        if let Some(title) = trimmed.strip_prefix("# ") {
            let title = title.trim();
            if !is_effectively_empty(title) {
                return title.to_string();
            }
        }
        if !is_effectively_empty(trimmed) {
            return trimmed.chars().take(50).collect();
        }
    }
    "Untitled".to_string()
}

// Utility: Generate preview from content (strip markdown formatting)
fn generate_preview(content: &str) -> String {
    let body = strip_frontmatter(content);
    // Skip the first line (title), find first non-empty line
    for line in body.lines().skip(1) {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            let stripped = strip_markdown(trimmed);
            if !stripped.is_empty() {
                return stripped.chars().take(100).collect();
            }
        }
    }
    String::new()
}

// Strip common markdown formatting from text
fn strip_markdown(text: &str) -> String {
    let mut result = text.to_string();

    // Remove heading markers (##, ###, etc.)
    let trimmed = result.trim_start();
    if trimmed.starts_with('#') {
        result = trimmed.trim_start_matches('#').trim_start().to_string();
    }

    // Remove strikethrough (~~text~~) - before other markers
    while let Some(start) = result.find("~~") {
        if let Some(end) = result[start + 2..].find("~~") {
            let inner = &result[start + 2..start + 2 + end];
            result = format!("{}{}{}", &result[..start], inner, &result[start + 4 + end..]);
        } else {
            break;
        }
    }

    // Remove bold (**text** or __text__) - before italic
    while let Some(start) = result.find("**") {
        if let Some(end) = result[start + 2..].find("**") {
            let inner = &result[start + 2..start + 2 + end];
            result = format!("{}{}{}", &result[..start], inner, &result[start + 4 + end..]);
        } else {
            break;
        }
    }
    while let Some(start) = result.find("__") {
        if let Some(end) = result[start + 2..].find("__") {
            let inner = &result[start + 2..start + 2 + end];
            result = format!("{}{}{}", &result[..start], inner, &result[start + 4 + end..]);
        } else {
            break;
        }
    }

    // Remove inline code (`code`)
    while let Some(start) = result.find('`') {
        if let Some(end) = result[start + 1..].find('`') {
            let inner = &result[start + 1..start + 1 + end];
            result = format!("{}{}{}", &result[..start], inner, &result[start + 2 + end..]);
        } else {
            break;
        }
    }

    // Remove images ![alt](url) - must come before links
    static IMG_RE: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"!\[([^\]]*)\]\([^)]+\)").unwrap());
    result = IMG_RE.replace_all(&result, "$1").to_string();

    // Remove links [text](url)
    static LINK_RE: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"\[([^\]]+)\]\([^)]+\)").unwrap());
    result = LINK_RE.replace_all(&result, "$1").to_string();

    // Remove italic (*text* or _text_) - simple approach after bold is removed
    // Match *text* where text doesn't contain *
    while let Some(start) = result.find('*') {
        if let Some(end) = result[start + 1..].find('*') {
            if end > 0 {
                let inner = &result[start + 1..start + 1 + end];
                result = format!("{}{}{}", &result[..start], inner, &result[start + 2 + end..]);
            } else {
                break;
            }
        } else {
            break;
        }
    }
    // Match _text_ where text doesn't contain _
    while let Some(start) = result.find('_') {
        if let Some(end) = result[start + 1..].find('_') {
            if end > 0 {
                let inner = &result[start + 1..start + 1 + end];
                result = format!("{}{}{}", &result[..start], inner, &result[start + 2 + end..]);
            } else {
                break;
            }
        } else {
            break;
        }
    }

    // Remove task list markers
    result = result
        .replace("- [ ] ", "")
        .replace("- [x] ", "")
        .replace("- [X] ", "");

    // Remove list markers at start (-, *, +, 1.)
    static LIST_RE: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"^(\s*[-+*]|\s*\d+\.)\s+").unwrap());
    result = LIST_RE.replace(&result, "").to_string();

    result.trim().to_string()
}

/// Directories to exclude from note discovery and ID resolution (app-internal, always excluded).
const EXCLUDED_DIRS: &[&str] = &[".git", ".scratch", ".gatuto", ".obsidian", ".trash", "assets"];

/// Default user-configurable directories to ignore (common build/dependency folders).
const DEFAULT_IGNORED_DIRS: &[&str] = &[
    "node_modules",
    ".next",
    ".nuxt",
    "dist",
    "build",
    "out",
    "target",
    "vendor",
    "__pycache__",
    ".venv",
    "venv",
    ".cache",
    "coverage",
    ".svn",
    ".hg",
    "bower_components",
    ".turbo",
    ".parcel-cache",
];

/// Get the effective ignored directories from settings (or defaults if not customized).
fn get_effective_ignored_dirs(settings: &Settings) -> Vec<String> {
    settings.ignored_patterns.clone().unwrap_or_else(|| {
        DEFAULT_IGNORED_DIRS.iter().map(|s| s.to_string()).collect()
    })
}

/// Filter for WalkDir: skips excluded and user-ignored directories.
fn is_visible_notes_entry(entry: &walkdir::DirEntry, ignored_dirs: &[String]) -> bool {
    if entry.file_type().is_dir() {
        let name = entry.file_name().to_str().unwrap_or("");
        return !EXCLUDED_DIRS.contains(&name) && !ignored_dirs.iter().any(|d| d == name);
    }
    true
}

/// Convert an absolute file path to a note ID (relative path from notes root, no .md extension, POSIX separators).
/// Returns None if the path is outside the root, not a .md file, or in an excluded/ignored directory.
fn id_from_abs_path(notes_root: &Path, file_path: &Path, ignored_dirs: &[String]) -> Option<String> {
    let rel = file_path.strip_prefix(notes_root).ok()?;

    // Skip files inside excluded or ignored directories.
    // Only block specific known dirs so that dot-prefixed *files* like ".foo.md" are still visible.
    for component in rel.parent().unwrap_or(Path::new("")).components() {
        if let std::path::Component::Normal(name) = component {
            let name_str = name.to_str()?;
            if EXCLUDED_DIRS.contains(&name_str) || ignored_dirs.iter().any(|d| d == name_str) {
                return None;
            }
        }
    }

    // Must be a .md file
    if file_path.extension()?.to_str()? != "md" {
        return None;
    }

    // Build ID: relative path without .md suffix, using POSIX separators.
    // Strip .md by converting to string and trimming (avoids with_extension
    // which breaks on stems containing dots like "meeting.2024-01-15.md").
    let rel_str = rel.to_str()?;
    let id = rel_str.strip_suffix(".md")?.replace(std::path::MAIN_SEPARATOR, "/");

    if id.is_empty() {
        None
    } else {
        Some(id)
    }
}

/// Convert a note ID to an absolute file path. Validates against path traversal.
fn abs_path_from_id(notes_root: &Path, id: &str) -> Result<PathBuf, String> {
    if id.contains('\\') {
        return Err("Invalid note ID: backslashes not allowed".to_string());
    }

    let rel = Path::new(id);

    for component in rel.components() {
        match component {
            std::path::Component::ParentDir => {
                return Err("Invalid note ID: parent directory references not allowed".to_string());
            }
            std::path::Component::CurDir => {
                return Err("Invalid note ID: current directory references not allowed".to_string());
            }
            std::path::Component::RootDir | std::path::Component::Prefix(_) => {
                return Err("Invalid note ID: absolute paths not allowed".to_string());
            }
            _ => {}
        }
    }

    // Append ".md" via OsString to avoid with_extension replacing dots in stems
    // (e.g. "meeting.2024-01-15" would become "meeting.md" with with_extension)
    let joined = notes_root.join(rel);
    let mut file_path_os = joined.into_os_string();
    file_path_os.push(".md");
    let file_path = PathBuf::from(file_path_os);

    if !file_path.starts_with(notes_root) {
        return Err("Invalid note ID: path escapes notes folder".to_string());
    }

    Ok(file_path)
}

// Get app config file path (in app data directory)
fn get_app_config_path(app: &AppHandle) -> Result<PathBuf> {
    let app_data = app.path().app_data_dir()?;
    std::fs::create_dir_all(&app_data)?;
    Ok(app_data.join("config.json"))
}

// Get per-folder settings file path (in .scratch/ within notes folder)
fn get_settings_path(notes_folder: &str) -> PathBuf {
    let scratch_dir = PathBuf::from(notes_folder).join(".scratch");
    std::fs::create_dir_all(&scratch_dir).ok();
    scratch_dir.join("settings.json")
}

// Get search index path
fn get_search_index_path(app: &AppHandle) -> Result<PathBuf> {
    let app_data = app.path().app_data_dir()?;
    std::fs::create_dir_all(&app_data)?;
    Ok(app_data.join("search_index"))
}

// Load app config from disk (notes folder path, linked folders, projects)
// Migrates existing config from legacy com.scratch.app on first launch if present.
fn load_app_config(app: &AppHandle) -> AppConfig {
    let path = match get_app_config_path(app) {
        Ok(p) => p,
        Err(_) => return AppConfig::default(),
    };

    if path.exists() {
        return std::fs::read_to_string(&path)
            .ok()
            .and_then(|content| serde_json::from_str(&content).ok())
            .unwrap_or_default();
    }

    // One-time migration from legacy com.scratch.app/config.json if it exists
    if let Some(legacy_path) = path
        .parent()
        .and_then(|p| p.parent())
        .map(|roaming| roaming.join("com.scratch.app").join("config.json"))
    {
        if legacy_path.exists() {
            if let Ok(content) = std::fs::read_to_string(&legacy_path) {
                if let Ok(config) = serde_json::from_str::<AppConfig>(&content) {
                    let _ = save_app_config(app, &config);
                    return config;
                }
            }
        }
    }

    AppConfig::default()
}

// Save app config to disk
fn save_app_config(app: &AppHandle, config: &AppConfig) -> Result<()> {
    let path = get_app_config_path(app)?;
    let content = serde_json::to_string_pretty(config)?;
    std::fs::write(path, content)?;
    Ok(())
}

// Load per-folder settings from disk
fn load_settings(notes_folder: &str) -> Settings {
    let path = get_settings_path(notes_folder);

    if path.exists() {
        std::fs::read_to_string(&path)
            .ok()
            .and_then(|content| serde_json::from_str(&content).ok())
            .unwrap_or_default()
    } else {
        Settings::default()
    }
}

// Save per-folder settings to disk
fn save_settings(notes_folder: &str, settings: &Settings) -> Result<()> {
    let path = get_settings_path(notes_folder);
    let content = serde_json::to_string_pretty(settings)?;
    std::fs::write(path, content)?;
    Ok(())
}

// Clean up old entries from debounce map (entries older than 5 seconds)
fn cleanup_debounce_map(map: &Mutex<HashMap<PathBuf, Instant>>) {
    let mut map = map.lock().expect("debounce map mutex");
    let now = Instant::now();
    map.retain(|_, last| now.duration_since(*last) < Duration::from_secs(5));
}

/// Split a note or folder ID into `(Option<folder_id>, relative_path)`.
/// Primary folder items have no `::` prefix; secondary linked folder items use `folder_id::rel_path`.
fn split_note_id(id: &str) -> (Option<&str>, &str) {
    if let Some((folder_id, rel)) = id.split_once("::") {
        (Some(folder_id), rel)
    } else {
        (None, id)
    }
}

/// Build a full note/folder ID from folder_id, primary flag, and relative path.
fn make_note_id(folder_id: &str, is_primary: bool, rel_id: &str) -> String {
    if is_primary {
        rel_id.to_string()
    } else if rel_id.is_empty() {
        format!("{}::", folder_id)
    } else {
        format!("{}::{}", folder_id, rel_id)
    }
}

/// Generate a stable short ID for a linked folder path.
fn make_folder_id(path: &Path) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let base = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("folder");
    let slug: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .chars()
        .take(20)
        .collect();
    let slug = if slug.is_empty() {
        "folder".to_string()
    } else {
        slug
    };

    let mut hasher = DefaultHasher::new();
    path.to_string_lossy().to_lowercase().hash(&mut hasher);
    let hash = (hasher.finish() & 0xffff) as u16;
    format!("{}-{:04x}", slug, hash)
}

/// Display name for a folder path.
fn folder_display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// Compare two paths for equality (case-insensitive on Windows, canonicalized when possible).
fn paths_match(a: &Path, b: &Path) -> bool {
    let ca = a.canonicalize().unwrap_or_else(|_| a.to_path_buf());
    let cb = b.canonicalize().unwrap_or_else(|_| b.to_path_buf());
    #[cfg(target_os = "windows")]
    {
        ca.to_string_lossy().eq_ignore_ascii_case(&cb.to_string_lossy())
    }
    #[cfg(not(target_os = "windows"))]
    {
        ca == cb
    }
}

/// Ensure `app_config.linked_folders` is populated and consistent with `app_config.notes_folder`.
fn ensure_linked_folders(app_config: &mut AppConfig) -> bool {
    let mut changed = false;
    if let Some(ref primary) = app_config.notes_folder {
        let primary_path = PathBuf::from(primary);
        let exists = app_config
            .linked_folders
            .iter()
            .any(|lf| paths_match(Path::new(&lf.path), &primary_path));
        if !exists {
            app_config.linked_folders.insert(
                0,
                LinkedFolder {
                    id: make_folder_id(&primary_path),
                    name: folder_display_name(&primary_path),
                    path: primary.clone(),
                },
            );
            changed = true;
        }
    } else if let Some(first) = app_config.linked_folders.first() {
        app_config.notes_folder = Some(first.path.clone());
        changed = true;
    }
    changed
}

/// Return `(folder_id, PathBuf, is_primary)` tuples for all linked folders.
fn collect_index_folders(app_config: &AppConfig) -> Vec<(String, PathBuf, bool)> {
    let primary_path = app_config.notes_folder.as_deref().map(Path::new);
    if app_config.linked_folders.is_empty() {
        if let Some(ref p) = app_config.notes_folder {
            let pb = PathBuf::from(p);
            return vec![(make_folder_id(&pb), pb, true)];
        }
        return vec![];
    }
    app_config
        .linked_folders
        .iter()
        .map(|lf| {
            let pb = PathBuf::from(&lf.path);
            let is_primary = primary_path
                .map(|pp| paths_match(&pb, pp))
                .unwrap_or(false);
            (lf.id.clone(), pb, is_primary)
        })
        .collect()
}

/// Resolve `(root_path, folder_id, is_primary)` for an optional `folder_id`.
fn resolve_folder_root(
    app_config: &AppConfig,
    folder_id: Option<&str>,
) -> Result<(PathBuf, String, bool), String> {
    let primary_path = app_config.notes_folder.as_deref().map(Path::new);
    if let Some(fid) = folder_id {
        if let Some(lf) = app_config.linked_folders.iter().find(|f| f.id == fid) {
            let pb = PathBuf::from(&lf.path);
            let is_primary = primary_path
                .map(|pp| paths_match(&pb, pp))
                .unwrap_or(false);
            return Ok((pb, lf.id.clone(), is_primary));
        }
        return Err(format!("Linked folder not found: {}", fid));
    }

    let primary = app_config
        .notes_folder
        .as_ref()
        .ok_or("Notes folder not set")?;
    let pb = PathBuf::from(primary);
    let fid = app_config
        .linked_folders
        .iter()
        .find(|f| paths_match(Path::new(&f.path), &pb))
        .map(|f| f.id.clone())
        .unwrap_or_else(|| make_folder_id(&pb));
    Ok((pb, fid, true))
}

/// Resolve a full note ID (`rel` or `folder_id::rel`) into `(root_path, abs_file_path, folder_id, is_primary, rel_id)`.
fn resolve_note_path(
    app_config: &AppConfig,
    id: &str,
) -> Result<(PathBuf, PathBuf, String, bool, String), String> {
    let (fid_opt, rel) = split_note_id(id);
    let (root, fid, is_primary) = resolve_folder_root(app_config, fid_opt)?;
    let abs = abs_path_from_id(&root, rel)?;
    Ok((root, abs, fid, is_primary, rel.to_string()))
}

/// Find the deepest linked folder containing `file_path`.
fn find_linked_folder_for_path(
    app_config: &AppConfig,
    file_path: &Path,
) -> Option<(LinkedFolder, bool)> {
    let canonical_file = file_path.canonicalize().ok()?;
    let primary_path = app_config.notes_folder.as_deref().map(Path::new);
    let mut best: Option<(LinkedFolder, bool, usize)> = None;

    for lf in &app_config.linked_folders {
        let lf_path = PathBuf::from(&lf.path);
        let Ok(canonical_dir) = lf_path.canonicalize() else {
            continue;
        };
        if canonical_file.starts_with(&canonical_dir) {
            let depth = canonical_dir.components().count();
            let is_primary = primary_path
                .map(|pp| paths_match(&lf_path, pp))
                .unwrap_or(false);
            if best.as_ref().map(|(_, _, d)| depth > *d).unwrap_or(true) {
                best = Some((lf.clone(), is_primary, depth));
            }
        }
    }

    best.map(|(lf, is_primary, _)| (lf, is_primary))
}

/// Update project note IDs when a single note is renamed/moved.
fn update_projects_note_id(app_config: &mut AppConfig, old_id: &str, new_id: &str) -> bool {
    let mut changed = false;
    for proj in &mut app_config.projects {
        for nid in &mut proj.note_ids {
            if nid == old_id {
                *nid = new_id.to_string();
                changed = true;
            }
        }
        for grp in &mut proj.groups {
            for nid in &mut grp.note_ids {
                if nid == old_id {
                    *nid = new_id.to_string();
                    changed = true;
                }
            }
        }
    }
    changed
}

/// Update project note IDs when a folder prefix changes.
fn update_projects_prefix(app_config: &mut AppConfig, old_prefix: &str, new_prefix: &str) -> bool {
    let mut changed = false;
    for proj in &mut app_config.projects {
        for nid in &mut proj.note_ids {
            if nid.starts_with(old_prefix) {
                *nid = format!("{}{}", new_prefix, &nid[old_prefix.len()..]);
                changed = true;
            }
        }
        for grp in &mut proj.groups {
            for nid in &mut grp.note_ids {
                if nid.starts_with(old_prefix) {
                    *nid = format!("{}{}", new_prefix, &nid[old_prefix.len()..]);
                    changed = true;
                }
            }
        }
    }
    changed
}

/// Remove a deleted note from all projects and project groups.
fn remove_note_from_projects(app_config: &mut AppConfig, id: &str) -> bool {
    let mut changed = false;
    for proj in &mut app_config.projects {
        let before = proj.note_ids.len();
        proj.note_ids.retain(|nid| nid != id);
        if proj.note_ids.len() != before {
            changed = true;
        }
        for grp in &mut proj.groups {
            let gbefore = grp.note_ids.len();
            grp.note_ids.retain(|nid| nid != id);
            if grp.note_ids.len() != gbefore {
                changed = true;
            }
        }
    }
    changed
}

/// Helper: assign a list of note IDs to a target project (and optional group), or unassign if None.
fn apply_assign_notes_to_project(
    app_config: &mut AppConfig,
    note_ids: &[String],
    project_id: Option<&str>,
    group_id: Option<&str>,
) -> Result<(), String> {
    if note_ids.is_empty() {
        return Ok(());
    }
    let id_set: HashSet<&str> = note_ids.iter().map(|s| s.as_str()).collect();
    // Remove these notes from every project and group first
    for proj in &mut app_config.projects {
        proj.note_ids.retain(|id| !id_set.contains(id.as_str()));
        for grp in &mut proj.groups {
            grp.note_ids.retain(|id| !id_set.contains(id.as_str()));
        }
    }
    if let Some(pid) = project_id {
        let proj = app_config
            .projects
            .iter_mut()
            .find(|p| p.id == pid)
            .ok_or("Project not found")?;
        if let Some(gid) = group_id {
            let grp = proj
                .groups
                .iter_mut()
                .find(|g| g.id == gid)
                .ok_or("Project group not found")?;
            for nid in note_ids {
                if !grp.note_ids.contains(nid) {
                    grp.note_ids.push(nid.clone());
                }
            }
        } else {
            for nid in note_ids {
                if !proj.note_ids.contains(nid) {
                    proj.note_ids.push(nid.clone());
                }
            }
        }
    }
    Ok(())
}

/// Link a folder into `AppConfig` if not already linked, updating asset scope, file watcher,
/// and triggering background search index sync.
fn ensure_folder_linked(
    app: &AppHandle,
    state: &AppState,
    folder_path: &Path,
) -> Result<(LinkedFolder, bool), String> {
    if !folder_path.is_dir() {
        return Err(format!("Folder does not exist: {:?}", folder_path));
    }
    let normalized = folder_path.to_string_lossy().into_owned();

    let (linked, is_primary, added, index_folders) = {
        let mut app_config = state.app_config.write().expect("app_config write lock");
        ensure_linked_folders(&mut app_config);

        if let Some(existing) = app_config
            .linked_folders
            .iter()
            .find(|lf| paths_match(Path::new(&lf.path), folder_path))
            .cloned()
        {
            let is_primary = app_config
                .notes_folder
                .as_deref()
                .map(|p| paths_match(Path::new(p), Path::new(&existing.path)))
                .unwrap_or(false);
            let folders = collect_index_folders(&app_config);
            (existing, is_primary, false, folders)
        } else {
            let is_first = app_config.notes_folder.is_none();
            let lf = LinkedFolder {
                id: make_folder_id(folder_path),
                name: folder_display_name(folder_path),
                path: normalized.clone(),
            };
            if is_first {
                app_config.notes_folder = Some(normalized.clone());
            }
            app_config.linked_folders.push(lf.clone());
            let _ = save_app_config(app, &app_config);
            let folders = collect_index_folders(&app_config);
            (lf, is_first, true, folders)
        }
    };

    if added {
        let _ = app.asset_protocol_scope().allow_directory(folder_path, true);

        // Restart file watcher so it watches the newly linked folder too
        let watch_folders = index_folders.clone();
        if let Ok(watcher_state) =
            setup_file_watcher(app.clone(), watch_folders, Arc::clone(&state.debounce_map))
        {
            let mut fw = state.file_watcher.lock().expect("file watcher mutex");
            *fw = Some(watcher_state);
        }

        // Sync search index in background
        {
            let mut index = state.search_index.lock().expect("search index mutex");
            *index = None;
        }
        let ignored_dirs = {
            let settings = state.settings.read().expect("settings read lock");
            get_effective_ignored_dirs(&settings)
        };
        spawn_search_index_init(app.clone(), index_folders, ignored_dirs, false);

        let _ = app.emit("linked-folders-changed", ());
    }

    Ok((linked, is_primary))
}

// Normalize notes folder path from plain paths and legacy file:// URIs.
fn normalize_notes_folder_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Notes folder path is empty".to_string());
    }

    if trimmed.starts_with("file://") {
        let parsed = url::Url::parse(trimmed)
            .map_err(|e| format!("Invalid file URL for notes folder: {}", e))?;
        return parsed
            .to_file_path()
            .map_err(|_| "Invalid file URL for notes folder".to_string());
    }

    Ok(PathBuf::from(trimmed))
}

/// Shared initialization logic for setting a notes folder.
/// Creates required directories, verifies write access, updates config/settings,
/// adds asset protocol scope, and rebuilds the search index.
fn initialize_notes_folder(app: &AppHandle, path_buf: &PathBuf, state: &AppState) -> Result<String, String> {
    let normalized_path = path_buf.to_string_lossy().into_owned();

    // Verify it's a valid directory
    if !path_buf.exists() {
        std::fs::create_dir_all(path_buf).map_err(|e| e.to_string())?;
    }

    // Create assets folder
    let assets = path_buf.join("assets");
    std::fs::create_dir_all(&assets).map_err(|e| e.to_string())?;

    // Create .scratch config folder
    let scratch_dir = path_buf.join(".scratch");
    std::fs::create_dir_all(&scratch_dir).map_err(|e| e.to_string())?;

    // Verify write access early to avoid later silent failures
    let write_test_path = scratch_dir.join(".write-test");
    std::fs::write(&write_test_path, b"ok")
        .map_err(|e| format!("Notes folder is not writable: {}", e))?;
    let _ = std::fs::remove_file(&write_test_path);

    // Load per-folder settings (starts fresh with defaults if none exist)
    let settings = load_settings(&normalized_path);

    // Update app config
    let index_folders = {
        let mut app_config = state.app_config.write().expect("app_config write lock");
        app_config.notes_folder = Some(normalized_path.clone());
        // Replace or prepend primary folder in linked_folders
        app_config
            .linked_folders
            .retain(|lf| !paths_match(Path::new(&lf.path), path_buf));
        app_config.linked_folders.insert(
            0,
            LinkedFolder {
                id: make_folder_id(path_buf),
                name: folder_display_name(path_buf),
                path: normalized_path.clone(),
            },
        );
        save_app_config(app, &app_config).map_err(|e| e.to_string())?;
        collect_index_folders(&app_config)
    };

    // Update settings in memory
    {
        let mut current_settings = state.settings.write().expect("settings write lock");
        *current_settings = settings;
    }

    // Add notes folder to asset protocol scope so images can be served
    let _ = app.asset_protocol_scope().allow_directory(path_buf, true);

    // Release any existing index lock and rebuild in the background
    {
        let mut index = state.search_index.lock().expect("search index mutex");
        *index = None;
    }
    let ignored_dirs = {
        let settings = state.settings.read().expect("settings read lock");
        get_effective_ignored_dirs(&settings)
    };
    spawn_search_index_init(app.clone(), index_folders, ignored_dirs, true);

    Ok(normalized_path)
}

/// Read only the first `max_bytes` of a file for fast title/preview extraction.
fn read_file_head(path: &Path, max_bytes: usize) -> std::io::Result<String> {
    use std::io::Read;
    let file = std::fs::File::open(path)?;
    let mut buf = Vec::with_capacity(max_bytes.min(4096));
    file.take(max_bytes as u64).read_to_end(&mut buf)?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

// TAURI COMMANDS

#[tauri::command]
fn get_notes_folder(state: State<AppState>) -> Option<String> {
    state
        .app_config
        .read()
        .expect("app_config read lock")
        .notes_folder
        .clone()
}

#[tauri::command]
fn set_notes_folder(app: AppHandle, path: String, state: State<AppState>) -> Result<(), String> {
    let path_buf = normalize_notes_folder_path(&path)?;
    initialize_notes_folder(&app, &path_buf, &state)?;
    Ok(())
}

#[tauri::command]
async fn list_notes(state: State<'_, AppState>) -> Result<Vec<NoteMetadata>, String> {
    let folders: Vec<(LinkedFolder, bool)> = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let primary_path = app_config.notes_folder.as_deref().map(Path::new);
        if app_config.linked_folders.is_empty() {
            match app_config.notes_folder.as_ref() {
                Some(p) => {
                    let pb = PathBuf::from(p);
                    vec![(
                        LinkedFolder {
                            id: make_folder_id(&pb),
                            name: folder_display_name(&pb),
                            path: p.clone(),
                        },
                        true,
                    )]
                }
                None => return Err("Notes folder not set".to_string()),
            }
        } else {
            app_config
                .linked_folders
                .iter()
                .map(|lf| {
                    let is_primary = primary_path
                        .map(|pp| paths_match(Path::new(&lf.path), pp))
                        .unwrap_or(false);
                    (lf.clone(), is_primary)
                })
                .collect()
        }
    };

    let ignored_dirs = {
        let settings = state.settings.read().expect("settings read lock");
        get_effective_ignored_dirs(&settings)
    };

    let discovered = tokio::task::spawn_blocking(move || {
        use walkdir::WalkDir;
        let mut results: Vec<NoteMetadata> = Vec::new();
        for (lf, is_primary) in folders {
            let folder_path = PathBuf::from(&lf.path);
            if !folder_path.exists() {
                continue;
            }
            for entry in WalkDir::new(&folder_path)
                .max_depth(10)
                .into_iter()
                .filter_entry(|e| is_visible_notes_entry(e, &ignored_dirs))
                .flatten()
            {
                let file_path = entry.path();
                if !file_path.is_file() {
                    continue;
                }
                if let Some(rel_id) = id_from_abs_path(&folder_path, file_path, &ignored_dirs) {
                    if let Ok(content) = read_file_head(file_path, 8192) {
                        let meta = entry.metadata().ok();
                        let modified = meta
                            .as_ref()
                            .and_then(|m| m.modified().ok())
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(0);
                        let created = meta
                            .as_ref()
                            .and_then(|m| m.created().ok())
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(modified);
                        let title = extract_title(&content);
                        let preview = generate_preview(&content);
                        let id = make_note_id(&lf.id, is_primary, &rel_id);
                        results.push(NoteMetadata {
                            id,
                            title,
                            preview,
                            modified,
                            created,
                            folder_id: lf.id.clone(),
                            folder_name: lf.name.clone(),
                            folder_path: lf.path.clone(),
                            rel_path: rel_id,
                        });
                    }
                }
            }
        }
        results
    })
    .await
    .map_err(|e| e.to_string())?;

    let mut notes = discovered;

    // Load pinned note IDs from settings
    let pinned_ids: HashSet<String> = {
        let settings = state.settings.read().expect("settings read lock");
        settings
            .pinned_note_ids
            .as_ref()
            .map(|ids| ids.iter().cloned().collect())
            .unwrap_or_default()
    };

    // Sort: pinned notes first (by date), then unpinned notes (by date)
    notes.sort_by(|a, b| {
        let a_pinned = pinned_ids.contains(&a.id);
        let b_pinned = pinned_ids.contains(&b.id);

        match (a_pinned, b_pinned) {
            (true, false) => std::cmp::Ordering::Less,    // a pinned, b not -> a first
            (false, true) => std::cmp::Ordering::Greater, // b pinned, a not -> b first
            _ => b.modified.cmp(&a.modified),             // both same status -> sort by date (newest first)
        }
    });

    // Update cache efficiently
    {
        let mut cache = state.notes_cache.write().expect("cache write lock");
        cache.clear();
        for note in &notes {
            cache.insert(note.id.clone(), note.clone());
        }
    }

    Ok(notes)
}

#[tauri::command]
async fn read_note(id: String, state: State<'_, AppState>) -> Result<Note, String> {
    let file_path = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let (_, abs, _, _, _) = resolve_note_path(&app_config, &id)?;
        abs
    };
    if !file_path.exists() {
        return Err("Note not found".to_string());
    }

    let content = fs::read_to_string(&file_path)
        .await
        .map_err(|e| e.to_string())?;
    let metadata = fs::metadata(&file_path)
        .await
        .map_err(|e| e.to_string())?;

    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    Ok(Note {
        id,
        title: extract_title(&content),
        content,
        path: file_path.to_string_lossy().into_owned(),
        modified,
    })
}

#[tauri::command]
async fn save_note(
    app: AppHandle,
    id: Option<String>,
    content: String,
    state: State<'_, AppState>,
) -> Result<Note, String> {
    let (folder_path, folder_id, is_primary) = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let fid_opt = id.as_deref().and_then(|s| split_note_id(s).0);
        resolve_folder_root(&app_config, fid_opt)?
    };

    let title = extract_title(&content);
    let sanitized_leaf = sanitize_filename(&title);

    // Determine the file ID and path, handling renames (preserving linked folder prefix)
    let (final_id, file_path, old_id) = if let Some(existing_id) = id {
        let (_, existing_rel) = split_note_id(&existing_id);
        let (dir_prefix, desired_rel) = if let Some(pos) = existing_rel.rfind('/') {
            let prefix = &existing_rel[..pos];
            (Some(prefix.to_string()), format!("{}/{}", prefix, sanitized_leaf))
        } else {
            (None, sanitized_leaf.clone())
        };

        let old_file_path = abs_path_from_id(&folder_path, existing_rel)?;

        if existing_rel != desired_rel {
            let mut new_rel = desired_rel.clone();
            let mut counter = 1;

            while new_rel != existing_rel
                && abs_path_from_id(&folder_path, &new_rel)
                    .map(|p| p.exists())
                    .unwrap_or(false)
            {
                new_rel = if let Some(ref prefix) = dir_prefix {
                    format!("{}/{}-{}", prefix, sanitized_leaf, counter)
                } else {
                    format!("{}-{}", sanitized_leaf, counter)
                };
                counter += 1;
            }

            let new_file_path = abs_path_from_id(&folder_path, &new_rel)?;
            let new_full_id = make_note_id(&folder_id, is_primary, &new_rel);
            (new_full_id, new_file_path, Some((existing_id, old_file_path)))
        } else {
            (existing_id, old_file_path, None)
        }
    } else {
        // New notes go in primary root
        let mut new_rel = sanitized_leaf.clone();
        let mut counter = 1;

        while abs_path_from_id(&folder_path, &new_rel)
            .map(|p| p.exists())
            .unwrap_or(false)
        {
            new_rel = format!("{}-{}", sanitized_leaf, counter);
            counter += 1;
        }

        let new_file_path = abs_path_from_id(&folder_path, &new_rel)?;
        let new_full_id = make_note_id(&folder_id, is_primary, &new_rel);
        (new_full_id, new_file_path, None)
    };

    // Write the file to the new path
    fs::write(&file_path, &content)
        .await
        .map_err(|e| e.to_string())?;

    // Delete old file AFTER successful write (to prevent data loss)
    if let Some((_, ref old_file_path)) = old_id {
        if old_file_path.exists() && *old_file_path != file_path {
            let _ = fs::remove_file(old_file_path).await;
        }
    }

    let metadata = fs::metadata(&file_path)
        .await
        .map_err(|e| e.to_string())?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    // Update search index (delete old entry if renamed, then add new)
    {
        let index = state.search_index.lock().expect("search index mutex");
        if let Some(ref search_index) = *index {
            if let Some((ref old_id_str, _)) = old_id {
                let _ = search_index.delete_note(old_id_str);
            }
            let _ = search_index.index_note(&final_id, &title, &content, modified);
        }
    }

    // Update cache and projects if renamed
    if let Some((ref old_id_str, _)) = old_id {
        {
            let mut cache = state.notes_cache.write().expect("cache write lock");
            cache.remove(old_id_str);
        }
        {
            let mut app_config = state.app_config.write().expect("app_config write lock");
            if update_projects_note_id(&mut app_config, old_id_str, &final_id) {
                let _ = save_app_config(&app, &app_config);
            }
        }
    }

    Ok(Note {
        id: final_id,
        title,
        content,
        path: file_path.to_string_lossy().into_owned(),
        modified,
    })
}

#[tauri::command]
async fn delete_note(
    app: AppHandle,
    id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let file_path = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let (_, abs, _, _, _) = resolve_note_path(&app_config, &id)?;
        abs
    };
    if file_path.exists() {
        fs::remove_file(&file_path)
            .await
            .map_err(|e| e.to_string())?;
    }

    // Update search index
    {
        let index = state.search_index.lock().expect("search index mutex");
        if let Some(ref search_index) = *index {
            let _ = search_index.delete_note(&id);
        }
    }

    // Remove from cache
    {
        let mut cache = state.notes_cache.write().expect("cache write lock");
        cache.remove(&id);
    }

    // Remove from projects
    {
        let mut app_config = state.app_config.write().expect("app_config write lock");
        if remove_note_from_projects(&mut app_config, &id) {
            let _ = save_app_config(&app, &app_config);
        }
    }

    Ok(())
}

#[tauri::command]
async fn create_note(target_folder: Option<String>, state: State<'_, AppState>) -> Result<Note, String> {
    let (fid_opt, rel_folder) = match target_folder.as_deref() {
        Some(tf) => {
            let (f, r) = split_note_id(tf);
            (f.map(|s| s.to_string()), r.trim_end_matches('/').to_string())
        }
        None => (None, String::new()),
    };

    let (folder_path, folder_id, is_primary) = {
        let app_config = state.app_config.read().expect("app_config read lock");
        resolve_folder_root(&app_config, fid_opt.as_deref())?
    };

    // Get template from settings (default "Untitled")
    let template = {
        let settings = state.settings.read().expect("settings read lock");
        settings
            .default_note_name
            .clone()
            .unwrap_or_else(|| "Untitled".to_string())
    };

    // Expand template tags
    let expanded = expand_note_name_template(&template);

    // Sanitize filename
    let sanitized = sanitize_filename(&expanded);

    // Prepend folder prefix if specified
    let sanitized = if rel_folder.is_empty() {
        sanitized
    } else {
        format!("{}/{}", rel_folder, sanitized)
    };

    // Handle {counter} tag
    let has_counter = template.contains("{counter}");
    let base_rel = if has_counter {
        sanitized.replace("{counter}", "1")
    } else {
        sanitized.clone()
    };

    let mut final_rel = base_rel.clone();
    let mut counter = if has_counter { 2 } else { 1 };

    // Ensure filename uniqueness
    while abs_path_from_id(&folder_path, &final_rel)
        .map(|p| p.exists())
        .unwrap_or(false)
    {
        if has_counter {
            final_rel = sanitized.replace("{counter}", &counter.to_string());
        } else {
            final_rel = format!("{}-{}", base_rel, counter);
        }
        counter += 1;
    }

    // Extract display title from filename
    let display_title = extract_title_from_id(&final_rel);
    let final_id = make_note_id(&folder_id, is_primary, &final_rel);

    let content = format!("# {}\n\n", display_title);
    let file_path = abs_path_from_id(&folder_path, &final_rel)?;

    // Create parent directories (for templates like {year}/{month}/{day})
    if let Some(parent) = file_path.parent() {
        fs::create_dir_all(parent)
            .await
            .map_err(|e| e.to_string())?;
    }

    fs::write(&file_path, &content)
        .await
        .map_err(|e| e.to_string())?;

    let modified = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    // Update search index
    {
        let index = state.search_index.lock().expect("search index mutex");
        if let Some(ref search_index) = *index {
            let _ = search_index.index_note(&final_id, &display_title, &content, modified);
        }
    }

    Ok(Note {
        id: final_id,
        title: display_title,
        content,
        path: file_path.to_string_lossy().into_owned(),
        modified,
    })
}

/// Validate a relative folder path against traversal attacks
const RESERVED_FOLDER_NAMES: &[&str] = &[".git", ".scratch", ".gatuto", ".obsidian", ".trash", "assets"];

fn validate_folder_path(path: &str) -> Result<(), String> {
    if path.contains('\\') {
        return Err("Invalid path: backslashes not allowed".to_string());
    }
    if path.is_empty() {
        return Err("Path cannot be empty".to_string());
    }
    let rel = Path::new(path);
    for component in rel.components() {
        match component {
            std::path::Component::ParentDir => {
                return Err("Path traversal not allowed".to_string());
            }
            std::path::Component::CurDir => {
                return Err("Invalid path: current directory references not allowed".to_string());
            }
            std::path::Component::RootDir | std::path::Component::Prefix(_) => {
                return Err("Invalid path: absolute paths not allowed".to_string());
            }
            std::path::Component::Normal(name) => {
                if let Some(name_str) = name.to_str() {
                    if RESERVED_FOLDER_NAMES.contains(&name_str) {
                        return Err(format!("'{}' is a reserved folder name", name_str));
                    }
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn list_folders(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let folders = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let list = collect_index_folders(&app_config);
        if list.is_empty() {
            return Err("Notes folder not set".to_string());
        }
        list
    };

    let ignored_dirs = {
        let settings = state.settings.read().expect("settings read lock");
        get_effective_ignored_dirs(&settings)
    };

    tokio::task::spawn_blocking(move || {
        let mut result = Vec::new();
        use walkdir::WalkDir;
        for (folder_id, fp, is_primary) in folders {
            if !fp.exists() {
                continue;
            }
            for entry in WalkDir::new(&fp)
                .max_depth(10)
                .into_iter()
                .filter_entry(|e| is_visible_notes_entry(e, &ignored_dirs))
                .flatten()
            {
                if entry.file_type().is_dir() && entry.path() != fp {
                    if let Ok(rel) = entry.path().strip_prefix(&fp) {
                        let rel_str = rel.to_string_lossy().replace('\\', "/");
                        if !rel_str.is_empty() {
                            result.push(make_note_id(&folder_id, is_primary, &rel_str));
                        }
                    }
                }
            }
        }
        result.sort();
        result
    })
    .await
    .map_err(|e| format!("Failed to list folders: {}", e))
}

#[tauri::command]
async fn create_folder(path: String, state: State<'_, AppState>) -> Result<(), String> {
    let (fid_opt, rel_path) = split_note_id(&path);
    let (folder_root, _, _) = {
        let app_config = state.app_config.read().expect("app_config read lock");
        resolve_folder_root(&app_config, fid_opt)?
    };

    validate_folder_path(rel_path)?;

    let target = folder_root.join(rel_path.replace('/', std::path::MAIN_SEPARATOR_STR));

    if !target.starts_with(&folder_root) {
        return Err("Invalid path: escapes notes folder".to_string());
    }

    fs::create_dir_all(&target)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
async fn delete_folder(path: String, state: State<'_, AppState>) -> Result<(), String> {
    let (fid_opt, rel_path) = split_note_id(&path);
    let (folder_root, _, _) = {
        let app_config = state.app_config.read().expect("app_config read lock");
        resolve_folder_root(&app_config, fid_opt)?
    };

    validate_folder_path(rel_path)?;

    let target = folder_root.join(rel_path.replace('/', std::path::MAIN_SEPARATOR_STR));

    if !target.starts_with(&folder_root) {
        return Err("Invalid path: escapes notes folder".to_string());
    }

    if !target.is_dir() {
        return Err("Path is not a directory".to_string());
    }

    // Remove notes from search index
    {
        let index = state.search_index.lock().expect("search index mutex");
        if let Some(ref search_index) = *index {
            let cache = state.notes_cache.read().expect("cache read lock");
            let prefix = format!("{}/", path);
            for note_id in cache.keys() {
                if note_id.starts_with(&prefix) {
                    let _ = search_index.delete_note(note_id);
                }
            }
        }
    }

    // Remove notes from cache
    {
        let mut cache = state.notes_cache.write().expect("cache write lock");
        let prefix = format!("{}/", path);
        cache.retain(|id, _| !id.starts_with(&prefix));
    }

    fs::remove_dir_all(&target)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
async fn rename_folder(
    app: AppHandle,
    old_path: String,
    new_name: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let (fid_opt, old_rel) = split_note_id(&old_path);
    let (folder_root, folder_id, is_primary, primary_folder, index_folders) = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let (root, fid, prim) = resolve_folder_root(&app_config, fid_opt)?;
        (
            root,
            fid,
            prim,
            app_config.notes_folder.clone(),
            collect_index_folders(&app_config),
        )
    };

    validate_folder_path(old_rel)?;

    // Sanitize new name (no slashes allowed in the name itself)
    let sanitized_name = new_name
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "-")
        .trim()
        .to_string();
    if sanitized_name.is_empty() {
        return Err("Folder name cannot be empty".to_string());
    }

    let old_target = folder_root.join(old_rel.replace('/', std::path::MAIN_SEPARATOR_STR));

    if !old_target.starts_with(&folder_root) {
        return Err("Invalid path: escapes notes folder".to_string());
    }
    if !old_target.is_dir() {
        return Err("Path is not a directory".to_string());
    }

    // Build new path: same parent, new name
    let new_target = old_target
        .parent()
        .ok_or("Cannot determine parent directory")?
        .join(&sanitized_name);

    if new_target.exists() {
        return Err("A folder with that name already exists".to_string());
    }

    // Compute old and new path prefixes for updating IDs
    let new_rel = if old_rel.contains('/') {
        let parent = &old_rel[..old_rel.rfind('/').unwrap()];
        format!("{}/{}", parent, sanitized_name)
    } else {
        sanitized_name.clone()
    };
    let new_path = make_note_id(&folder_id, is_primary, &new_rel);
    let old_prefix = format!("{}/", old_path);
    let new_prefix = format!("{}/", new_path);

    // Rename on disk
    tokio::fs::rename(&old_target, &new_target)
        .await
        .map_err(|e| e.to_string())?;

    // Update pinned note IDs in settings
    if let Some(ref pf) = primary_folder {
        let mut settings = state.settings.write().expect("settings write lock");
        if let Some(ref mut pinned) = settings.pinned_note_ids {
            for id in pinned.iter_mut() {
                if id.starts_with(&old_prefix) {
                    *id = format!("{}{}", new_prefix, &id[old_prefix.len()..]);
                } else if *id == old_path {
                    *id = new_path.clone();
                }
            }
        }
        let _ = save_settings(pf, &settings);
    }

    // Update project note IDs
    {
        let mut app_config = state.app_config.write().expect("app_config write lock");
        if update_projects_prefix(&mut app_config, &old_prefix, &new_prefix) {
            let _ = save_app_config(&app, &app_config);
        }
    }

    // Update cache
    {
        let mut cache = state.notes_cache.write().expect("cache write lock");
        let updates: Vec<(String, String)> = cache
            .keys()
            .filter(|id| id.starts_with(&old_prefix))
            .map(|id| {
                let new_id = format!("{}{}", new_prefix, &id[old_prefix.len()..]);
                (id.clone(), new_id)
            })
            .collect();
        for (old_id, new_id) in updates {
            if let Some(mut meta) = cache.remove(&old_id) {
                meta.id = new_id.clone();
                meta.rel_path = split_note_id(&new_id).1.to_string();
                cache.insert(new_id, meta);
            }
        }
    }

    // Sync search index for affected notes
    {
        let index = state.search_index.lock().expect("search index mutex");
        if let Some(ref search_index) = *index {
            let ignored_dirs = {
                let settings = state.settings.read().expect("settings read lock");
                get_effective_ignored_dirs(&settings)
            };
            let _ = search_index.sync_index(&index_folders, &ignored_dirs);
        }
    }

    Ok(())
}

#[tauri::command]
async fn move_note(
    app: AppHandle,
    id: String,
    target_folder: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let (
        source_path,
        src_rel,
        dest_root,
        dest_fid,
        dest_is_primary,
        dest_rel_folder,
        primary_folder,
        index_folders,
    ) = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let (_, src_abs, _, _, src_rel) = resolve_note_path(&app_config, &id)?;
        let (dest_fid_opt, dest_rel) = split_note_id(&target_folder);
        let (d_root, d_fid, d_prim) = resolve_folder_root(&app_config, dest_fid_opt)?;
        (
            src_abs,
            src_rel,
            d_root,
            d_fid,
            d_prim,
            dest_rel.trim_end_matches('/').to_string(),
            app_config.notes_folder.clone(),
            collect_index_folders(&app_config),
        )
    };

    if !source_path.exists() {
        return Err("Note not found".to_string());
    }

    // Extract the filename (leaf) from the note's relative path
    let leaf = src_rel.rsplit('/').next().unwrap_or(&src_rel);

    // Build new relative path and full ID
    let new_rel = if dest_rel_folder.is_empty() {
        leaf.to_string()
    } else {
        validate_folder_path(&dest_rel_folder)?;
        format!("{}/{}", dest_rel_folder, leaf)
    };
    let new_id = make_note_id(&dest_fid, dest_is_primary, &new_rel);

    if new_id == id {
        return Ok(id);
    }

    let dest_path = abs_path_from_id(&dest_root, &new_rel)?;

    // Ensure target directory exists
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
    }

    // Handle collision
    if dest_path.exists() {
        return Err("A note with that name already exists in the target folder".to_string());
    }

    // Move file (fallback to copy+remove if moving across drives)
    if tokio::fs::rename(&source_path, &dest_path).await.is_err() {
        tokio::fs::copy(&source_path, &dest_path)
            .await
            .map_err(|e| e.to_string())?;
        tokio::fs::remove_file(&source_path)
            .await
            .map_err(|e| e.to_string())?;
    }

    // Update pinned note IDs
    if let Some(ref pf) = primary_folder {
        let mut settings = state.settings.write().expect("settings write lock");
        if let Some(ref mut pinned) = settings.pinned_note_ids {
            for pin_id in pinned.iter_mut() {
                if *pin_id == id {
                    *pin_id = new_id.clone();
                }
            }
        }
        let _ = save_settings(pf, &settings);
    }

    // Update project note IDs
    {
        let mut app_config = state.app_config.write().expect("app_config write lock");
        if update_projects_note_id(&mut app_config, &id, &new_id) {
            let _ = save_app_config(&app, &app_config);
        }
    }

    // Update cache
    {
        let mut cache = state.notes_cache.write().expect("cache write lock");
        if let Some(mut meta) = cache.remove(&id) {
            meta.id = new_id.clone();
            meta.rel_path = new_rel;
            cache.insert(new_id.clone(), meta);
        }
    }

    // Sync search index
    {
        let index = state.search_index.lock().expect("search index mutex");
        if let Some(ref search_index) = *index {
            let ignored_dirs = {
                let settings = state.settings.read().expect("settings read lock");
                get_effective_ignored_dirs(&settings)
            };
            let _ = search_index.sync_index(&index_folders, &ignored_dirs);
        }
    }

    Ok(new_id)
}

#[tauri::command]
async fn move_folder(
    app: AppHandle,
    path: String,
    target_parent: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let (
        src_root,
        src_rel,
        dest_root,
        dest_fid,
        dest_is_primary,
        dest_rel_parent,
        primary_folder,
        index_folders,
    ) = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let (src_fid_opt, s_rel) = split_note_id(&path);
        let (s_root, _, _) = resolve_folder_root(&app_config, src_fid_opt)?;
        let (dest_fid_opt, d_rel) = split_note_id(&target_parent);
        let (d_root, d_fid, d_prim) = resolve_folder_root(&app_config, dest_fid_opt)?;
        (
            s_root,
            s_rel.to_string(),
            d_root,
            d_fid,
            d_prim,
            d_rel.trim_end_matches('/').to_string(),
            app_config.notes_folder.clone(),
            collect_index_folders(&app_config),
        )
    };

    validate_folder_path(&src_rel)?;
    if !dest_rel_parent.is_empty() {
        validate_folder_path(&dest_rel_parent)?;
    }

    let source = src_root.join(src_rel.replace('/', std::path::MAIN_SEPARATOR_STR));

    if !source.is_dir() {
        return Err("Source is not a directory".to_string());
    }

    // Get folder name
    let name = source
        .file_name()
        .ok_or("Cannot determine folder name")?
        .to_string_lossy()
        .to_string();

    let dest = if dest_rel_parent.is_empty() {
        dest_root.join(&name)
    } else {
        dest_root
            .join(dest_rel_parent.replace('/', std::path::MAIN_SEPARATOR_STR))
            .join(&name)
    };

    // Prevent moving into itself
    if dest.starts_with(&source) {
        return Err("Cannot move a folder into itself".to_string());
    }

    if dest.exists() {
        return Err("A folder with that name already exists in the target".to_string());
    }

    // Ensure target parent exists
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
    }

    // Compute old and new path prefixes for updating IDs
    let new_rel = if dest_rel_parent.is_empty() {
        name.clone()
    } else {
        format!("{}/{}", dest_rel_parent, name)
    };
    let new_path = make_note_id(&dest_fid, dest_is_primary, &new_rel);
    let old_prefix = format!("{}/", path);
    let new_prefix = format!("{}/", new_path);

    tokio::fs::rename(&source, &dest)
        .await
        .map_err(|e| e.to_string())?;

    // Update pinned note IDs
    if let Some(ref pf) = primary_folder {
        let mut settings = state.settings.write().expect("settings write lock");
        if let Some(ref mut pinned) = settings.pinned_note_ids {
            for pin_id in pinned.iter_mut() {
                if pin_id.starts_with(&old_prefix) {
                    *pin_id = format!("{}{}", new_prefix, &pin_id[old_prefix.len()..]);
                }
            }
        }
        let _ = save_settings(pf, &settings);
    }

    // Update project note IDs
    {
        let mut app_config = state.app_config.write().expect("app_config write lock");
        if update_projects_prefix(&mut app_config, &old_prefix, &new_prefix) {
            let _ = save_app_config(&app, &app_config);
        }
    }

    // Update cache
    {
        let mut cache = state.notes_cache.write().expect("cache write lock");
        let updates: Vec<(String, String)> = cache
            .keys()
            .filter(|id| id.starts_with(&old_prefix))
            .map(|id| {
                let new_id = format!("{}{}", new_prefix, &id[old_prefix.len()..]);
                (id.clone(), new_id)
            })
            .collect();
        for (old_id, new_id) in updates {
            if let Some(mut meta) = cache.remove(&old_id) {
                meta.id = new_id.clone();
                meta.rel_path = split_note_id(&new_id).1.to_string();
                cache.insert(new_id, meta);
            }
        }
    }

    // Sync search index
    {
        let index = state.search_index.lock().expect("search index mutex");
        if let Some(ref search_index) = *index {
            let ignored_dirs = {
                let settings = state.settings.read().expect("settings read lock");
                get_effective_ignored_dirs(&settings)
            };
            let _ = search_index.sync_index(&index_folders, &ignored_dirs);
        }
    }

    Ok(())
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Settings {
    state.settings.read().expect("settings read lock").clone()
}

#[tauri::command]
fn update_settings(
    new_settings: Settings,
    state: State<AppState>,
) -> Result<(), String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone().ok_or("Notes folder not set")?
    };

    {
        let mut settings = state.settings.write().expect("settings write lock");
        *settings = new_settings;
    }

    let settings = state.settings.read().expect("settings read lock");
    save_settings(&folder, &settings).map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
fn update_git_enabled(
    enabled: Option<bool>,
    expected_folder: String,
    state: State<AppState>,
) -> Result<(), String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let folder = app_config.notes_folder.clone().ok_or("Notes folder not set")?;

        if folder != expected_folder {
            return Err("Notes folder changed".to_string());
        }

        folder
    };

    {
        let mut settings = state.settings.write().expect("settings write lock");
        settings.git_enabled = enabled;
    }

    let settings = state.settings.read().expect("settings read lock");
    save_settings(&folder, &settings).map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
async fn write_file(path: String, contents: Vec<u8>) -> Result<(), String> {
    fs::write(&path, contents)
        .await
        .map_err(|_| "Failed to write file".to_string())
}

#[tauri::command]
fn preview_note_name(template: String) -> Result<String, String> {
    let expanded = expand_note_name_template(&template);
    let sanitized = sanitize_filename(&expanded);

    // Show first note name (with counter as 1 if present)
    let preview = if template.contains("{counter}") {
        sanitized.replace("{counter}", "1")
    } else {
        sanitized
    };

    Ok(preview)
}

// Preview mode: file content returned by read_file_direct / save_file_direct
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileContent {
    pub path: String,
    pub content: String,
    pub title: String,
    pub modified: i64,
}

/// Validate a file path for preview mode direct file operations.
/// Ensures the path is a markdown file and resolves symlinks.
fn validate_preview_path(path: &str) -> Result<PathBuf, String> {
    let file_path = PathBuf::from(path);

    // Must have a markdown extension
    match file_path.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown") => {}
        _ => return Err("Only .md and .markdown files are allowed".to_string()),
    }

    // Resolve symlinks to get the real path
    let canonical = file_path
        .canonicalize()
        .map_err(|e| format!("Cannot resolve file path: {}", e))?;

    Ok(canonical)
}

#[tauri::command]
async fn read_file_direct(path: String) -> Result<FileContent, String> {
    let canonical = validate_preview_path(&path)?;

    if !canonical.is_file() {
        return Err(format!("Not a file: {}", path));
    }

    let content = fs::read_to_string(&canonical)
        .await
        .map_err(|_| "Failed to read file".to_string())?;
    let metadata = fs::metadata(&canonical)
        .await
        .map_err(|_| "Failed to read metadata".to_string())?;

    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let title = extract_title(&content);

    Ok(FileContent {
        path,
        content,
        title,
        modified,
    })
}

#[tauri::command]
async fn save_file_direct(path: String, content: String) -> Result<FileContent, String> {
    // For save, the file must already exist (we validate extension + path security)
    let canonical = validate_preview_path(&path)?;

    if !canonical.is_file() {
        return Err(format!("Not a file: {}", path));
    }

    fs::write(&canonical, &content)
        .await
        .map_err(|_| "Failed to write file".to_string())?;

    let metadata = fs::metadata(&canonical)
        .await
        .map_err(|_| "Failed to read metadata".to_string())?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let title = extract_title(&content);

    Ok(FileContent {
        path,
        content,
        title,
        modified,
    })
}

#[tauri::command]
async fn import_file_to_folder(
    app: AppHandle,
    path: String,
    state: State<'_, AppState>,
) -> Result<NoteMetadata, String> {
    let source = validate_preview_path(&path)?;
    if !source.is_file() {
        return Err(format!("Not a file: {}", path));
    }

    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config
            .notes_folder
            .clone()
            .ok_or("Notes folder not set")?
    };
    let folder_path = PathBuf::from(&folder);

    // Read the source file content
    let content = fs::read_to_string(&source)
        .await
        .map_err(|_| "Failed to read source file".to_string())?;

    // Derive the note ID from the title (H1 heading), falling back to filename
    let extracted_title = extract_title(&content);
    let base_name = if extracted_title.trim().is_empty() {
        source
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled")
            .to_string()
    } else {
        extracted_title.trim().to_string()
    };
    let base_id = sanitize_filename(&base_name);

    // Atomically create the file and write content via the handle
    let mut final_id = base_id.clone();
    let mut counter = 1;
    loop {
        let candidate = abs_path_from_id(&folder_path, &final_id)?;
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
            .await
        {
            Ok(mut file) => {
                if file.write_all(content.as_bytes()).await.is_err() {
                    // Clean up the empty file on write failure
                    let _ = fs::remove_file(&candidate).await;
                    return Err("Failed to write file".to_string());
                }
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                final_id = format!("{}-{}", base_id, counter);
                counter += 1;
            }
            Err(_) => return Err("Failed to create file".to_string()),
        }
    };

    let modified = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    // Update search index
    {
        let index = state.search_index.lock().expect("search index mutex");
        if let Some(ref search_index) = *index {
            let _ = search_index.index_note(&final_id, &extracted_title, &content, modified);
        }
    }

    let preview = content
        .lines()
        .skip(1)
        .filter(|l| !l.trim().is_empty())
        .take(3)
        .collect::<Vec<_>>()
        .join(" ");

    let (folder_id, folder_name) = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let fp = PathBuf::from(&folder);
        let fid = app_config
            .linked_folders
            .iter()
            .find(|lf| paths_match(Path::new(&lf.path), &fp))
            .map(|lf| (lf.id.clone(), lf.name.clone()))
            .unwrap_or_else(|| (make_folder_id(&fp), folder_display_name(&fp)));
        fid
    };

    let metadata = NoteMetadata {
        id: final_id.clone(),
        title: extracted_title,
        preview,
        modified,
        created: modified,
        folder_id,
        folder_name,
        folder_path: folder,
        rel_path: final_id,
    };

    // Update notes cache so fallback search sees the imported note immediately
    {
        let mut cache = state.notes_cache.write().expect("cache write lock");
        cache.insert(metadata.id.clone(), metadata.clone());
    }

    // Tell the main window to select the imported note and focus it
    let _ = app.emit_to("main", "select-note", &metadata.id);
    if let Some(main_window) = app.get_webview_window("main") {
        let _ = main_window.set_focus();
    }

    Ok(metadata)
}

#[tauri::command]
async fn search_notes(query: String, state: State<'_, AppState>) -> Result<Vec<SearchResult>, String> {
    let trimmed_query = query.trim().to_string();
    if trimmed_query.is_empty() {
        return Ok(vec![]);
    }

    // Check if search index is available and use it (scoped to drop lock before await)
    let indexed_result = {
        let index = state.search_index.lock().expect("search index mutex");
        (*index).as_ref().map(|search_index| {
            search_index.search(&trimmed_query, 20).map_err(|e| e.to_string())
        })
    };

    match indexed_result {
        Some(Ok(results)) if !results.is_empty() => Ok(results),
        Some(Ok(_)) => {
            // Tantivy can miss partial/fuzzy matches; fall back to substring search.
            fallback_search(&trimmed_query, &state).await
        }
        Some(Err(e)) => {
            eprintln!("Tantivy search error, falling back to substring search: {}", e);
            fallback_search(&trimmed_query, &state).await
        }
        None => {
            // Fallback to simple search if index not available
            fallback_search(&trimmed_query, &state).await
        }
    }
}

// Fallback search when Tantivy index isn't available - searches title and full content
async fn fallback_search(query: &str, state: &State<'_, AppState>) -> Result<Vec<SearchResult>, String> {
    let app_config_snapshot = {
        state.app_config.read().expect("app_config read lock").clone()
    };

    if app_config_snapshot.notes_folder.is_none() && app_config_snapshot.linked_folders.is_empty() {
        return Ok(vec![]);
    }

    // Collect cache data upfront to avoid holding lock during async operations
    let cache_data: Vec<(String, String, String, i64)> = {
        let cache = state.notes_cache.read().expect("cache read lock");
        cache
            .values()
            .map(|note| {
                (
                    note.id.clone(),
                    note.title.clone(),
                    note.preview.clone(),
                    note.modified,
                )
            })
            .collect()
    };

    let query_lower = query.to_lowercase();
    let mut results: Vec<SearchResult> = Vec::new();

    for (id, title, preview, modified) in cache_data {
        let title_lower = title.to_lowercase();

        let mut score = 0.0f32;
        if title_lower.contains(&query_lower) {
            score += 50.0;
        }

        // Read file content asynchronously and search in it
        let file_path = match resolve_note_path(&app_config_snapshot, &id) {
            Ok((_, p, _, _, _)) => p,
            Err(_) => continue,
        };
        if let Ok(content) = tokio::fs::read_to_string(&file_path).await {
            let content_lower = content.to_lowercase();
            if content_lower.contains(&query_lower) {
                // Higher score if in title, lower if only in content
                if score == 0.0 {
                    score += 10.0;
                } else {
                    score += 5.0;
                }
            }
        }

        if score > 0.0 {
            results.push(SearchResult {
                id,
                title,
                preview,
                modified,
                score,
            });
        }
    }

    results.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    results.truncate(20);

    Ok(results)
}

// File watcher event payload
#[derive(Clone, Serialize)]
struct FileChangeEvent {
    kind: String,
    path: String,
    changed_ids: Vec<String>,
}

fn setup_file_watcher(
    app: AppHandle,
    watch_folders: Vec<(String, PathBuf, bool)>,
    debounce_map: Arc<Mutex<HashMap<PathBuf, Instant>>>,
) -> Result<FileWatcherState, String> {
    let folders_for_cb = watch_folders.clone();
    let app_handle = app.clone();

    let watcher = RecommendedWatcher::new(
        move |res: Result<notify::Event, notify::Error>| {
            if let Ok(event) = res {
                for path in event.paths.iter() {
                    // Read current ignored patterns from settings
                    let ignored_dirs = if let Some(state) = app_handle.try_state::<AppState>() {
                        let settings = state.settings.read().expect("settings read lock");
                        get_effective_ignored_dirs(&settings)
                    } else {
                        DEFAULT_IGNORED_DIRS.iter().map(|s| s.to_string()).collect()
                    };

                    let note_id = folders_for_cb.iter().find_map(|(fid, root, is_primary)| {
                        id_from_abs_path(root, path, &ignored_dirs)
                            .map(|rel| make_note_id(fid, *is_primary, &rel))
                    });
                    let note_id = match note_id {
                        Some(id) => id,
                        None => continue,
                    };

                    // Debounce with cleanup
                    {
                        let mut map = debounce_map.lock().expect("debounce map mutex");
                        let now = Instant::now();

                        if map.len() > 100 {
                            map.retain(|_, last| now.duration_since(*last) < Duration::from_secs(5));
                        }

                        if let Some(last) = map.get(path) {
                            if now.duration_since(*last) < Duration::from_millis(500) {
                                continue;
                            }
                        }
                        map.insert(path.clone(), now);
                    }

                    let kind = match event.kind {
                        notify::EventKind::Create(_) => "created",
                        notify::EventKind::Modify(_) => "modified",
                        notify::EventKind::Remove(_) => "deleted",
                        // Some backends emit Any for renames or unclassified changes
                        notify::EventKind::Any => "modified",
                        _ => continue,
                    };

                    // Update search index for external file changes
                    if let Some(state) = app_handle.try_state::<AppState>() {
                        let index = state.search_index.lock().expect("search index mutex");
                        if let Some(ref search_index) = *index {
                            match kind {
                                "created" | "modified" => {
                                    match std::fs::read_to_string(path) {
                                        Ok(content) => {
                                            let title = extract_title(&content);
                                            let modified = std::fs::metadata(path)
                                                .ok()
                                                .and_then(|m| m.modified().ok())
                                                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                                                .map(|d| d.as_secs() as i64)
                                                .unwrap_or(0);
                                            let _ = search_index.index_note(&note_id, &title, &content, modified);
                                        }
                                        Err(_) => {
                                            // File gone between event and read — treat as deletion
                                            if !path.exists() {
                                                let _ = search_index.delete_note(&note_id);
                                            }
                                        }
                                    }
                                }
                                "deleted" => {
                                    let _ = search_index.delete_note(&note_id);
                                }
                                _ => {}
                            }
                        }
                    }

                    // Determine the actual kind for the frontend event
                    // (a "modified" event on a non-existent file is really a delete)
                    let effective_kind = if kind == "modified" && !path.exists() {
                        "deleted"
                    } else {
                        kind
                    };

                    let _ = app_handle.emit(
                        "file-change",
                        FileChangeEvent {
                            kind: effective_kind.to_string(),
                            path: path.to_string_lossy().into_owned(),
                            changed_ids: vec![note_id.clone()],
                        },
                    );
                }
            }
        },
        Config::default(),
    )
    .map_err(|e| e.to_string())?;

    let mut watcher = watcher;

    // Watch all linked folders recursively for .md files in subfolders
    for (_, folder_path, _) in &watch_folders {
        if folder_path.exists() {
            let _ = watcher.watch(folder_path, RecursiveMode::Recursive);
        }
    }

    Ok(FileWatcherState { watcher })
}

#[tauri::command]
fn start_file_watcher(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    let folders = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let list = collect_index_folders(&app_config);
        if list.is_empty() {
            return Err("Notes folder not set".to_string());
        }
        list
    };

    // Clean up debounce map before starting
    cleanup_debounce_map(&state.debounce_map);

    let watcher_state = setup_file_watcher(
        app,
        folders,
        Arc::clone(&state.debounce_map),
    )?;

    let mut file_watcher = state.file_watcher.lock().expect("file watcher mutex");
    *file_watcher = Some(watcher_state);

    Ok(())
}

#[tauri::command]
fn copy_to_clipboard(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_clipboard_image(
    base64_data: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    // Guard against empty clipboard payload
    if base64_data.trim().is_empty() {
        return Err("Clipboard data is empty".to_string());
    }

    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config
            .notes_folder
            .clone()
            .ok_or("Notes folder not set")?
    };

    // Decode base64
    let image_data = base64::engine::general_purpose::STANDARD
        .decode(&base64_data)
        .map_err(|_| "Failed to decode base64 image data".to_string())?;

    // Guard against zero-byte files
    if image_data.is_empty() {
        return Err("Decoded image data is empty".to_string());
    }

    // Create assets folder path
    let assets_dir = PathBuf::from(&folder).join("assets");
    fs::create_dir_all(&assets_dir)
        .await
        .map_err(|e| e.to_string())?;

    // Generate unique filename with timestamp
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut target_name = format!("screenshot-{}.png", timestamp);
    let mut counter = 1;
    let mut target_path = assets_dir.join(&target_name);

    while target_path.exists() {
        target_name = format!("screenshot-{}-{}.png", timestamp, counter);
        target_path = assets_dir.join(&target_name);
        counter += 1;
    }

    // Write the file
    fs::write(&target_path, &image_data)
        .await
        .map_err(|_| "Failed to write image".to_string())?;

    // Return relative path
    Ok(format!("assets/{}", target_name))
}

#[tauri::command]
async fn copy_image_to_assets(
    source_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config
            .notes_folder
            .clone()
            .ok_or("Notes folder not set")?
    };

    let source = PathBuf::from(&source_path);
    if !source.exists() {
        return Err("Source image file does not exist".to_string());
    }

    // Get file extension
    let extension = source
        .extension()
        .and_then(|e| e.to_str())
        .ok_or("Invalid file extension")?;

    const ALLOWED_IMAGE_EXTENSIONS: &[&str] = &[
        "jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "tiff", "tif", "ico", "avif",
    ];
    let ext_lower = extension.to_lowercase();
    if !ALLOWED_IMAGE_EXTENSIONS.contains(&ext_lower.as_str()) {
        return Err("Only image files can be copied to assets".to_string());
    }

    // Get original filename (without extension)
    let original_name = source
        .file_stem()
        .and_then(|n| n.to_str())
        .unwrap_or("image");

    // Sanitize the filename
    let sanitized_name = sanitize_filename(original_name);

    // Create assets folder path
    let assets_dir = PathBuf::from(&folder).join("assets");
    fs::create_dir_all(&assets_dir)
        .await
        .map_err(|e| e.to_string())?;

    // Generate unique filename
    let mut target_name = format!("{}.{}", sanitized_name, extension);
    let mut counter = 1;
    let mut target_path = assets_dir.join(&target_name);

    while target_path.exists() {
        target_name = format!("{}-{}.{}", sanitized_name, counter, extension);
        target_path = assets_dir.join(&target_name);
        counter += 1;
    }

    // Copy the file
    fs::copy(&source, &target_path)
        .await
        .map_err(|_| "Failed to copy image".to_string())?;

    // Return both relative path and filename for frontend to construct the URL
    Ok(format!("assets/{}", target_name))
}

#[tauri::command]
async fn save_diagram_svg(
    kind: String,
    svg_content: String,
    existing_path: Option<String>,
    note_folder_path: Option<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    if !matches!(kind.as_str(), "drawio" | "excalidraw") {
        return Err("Invalid diagram kind".to_string());
    }
    if svg_content.trim().is_empty() {
        return Err("Diagram SVG content is empty".to_string());
    }

    // Overwrite existing diagram file if editing
    if let Some(existing) = existing_path {
        let trimmed = existing.trim();
        if !trimmed.is_empty() {
            let target = PathBuf::from(trimmed);
            let name = target
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_lowercase();
            if name.ends_with(".drawio.svg") || name.ends_with(".excalidraw.svg") {
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)
                        .await
                        .map_err(|e| e.to_string())?;
                }
                fs::write(&target, svg_content.as_bytes())
                    .await
                    .map_err(|e| format!("Failed to save diagram: {}", e))?;
                return Ok(target.to_string_lossy().into_owned());
            }
        }
    }

    let folder = match note_folder_path {
        Some(f) if !f.trim().is_empty() => f,
        _ => {
            let app_config = state.app_config.read().expect("app_config read lock");
            app_config
                .notes_folder
                .clone()
                .ok_or("Notes folder not set")?
        }
    };

    let assets_dir = PathBuf::from(&folder).join("assets");
    fs::create_dir_all(&assets_dir)
        .await
        .map_err(|e| e.to_string())?;

    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut target_name = format!("diagram-{}.{}.svg", timestamp, kind);
    let mut counter = 1;
    let mut target_path = assets_dir.join(&target_name);
    while target_path.exists() {
        target_name = format!("diagram-{}-{}.{}.svg", timestamp, counter, kind);
        target_path = assets_dir.join(&target_name);
        counter += 1;
    }

    fs::write(&target_path, svg_content.as_bytes())
        .await
        .map_err(|e| format!("Failed to write diagram file: {}", e))?;

    Ok(target_path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn read_diagram_svg(file_path: String) -> Result<String, String> {
    let path = PathBuf::from(&file_path);
    if !path.is_file() {
        return Err(format!("Diagram file not found: {}", file_path));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext != "svg" {
        return Err("Only SVG diagram files are supported".to_string());
    }
    fs::read_to_string(&path)
        .await
        .map_err(|e| format!("Failed to read diagram file: {}", e))
}

#[tauri::command]
fn rebuild_search_index(state: State<AppState>) -> Result<(), String> {
    let folders = {
        let app_config = state.app_config.read().expect("app_config read lock");
        let list = collect_index_folders(&app_config);
        if list.is_empty() {
            return Err("Notes folder not set".to_string());
        }
        list
    };

    let ignored_dirs = {
        let settings = state.settings.read().expect("settings read lock");
        get_effective_ignored_dirs(&settings)
    };

    let index = state.search_index.lock().expect("search index mutex");
    match index.as_ref() {
        Some(search_index) => search_index
            .rebuild_index(&folders, &ignored_dirs)
            .map_err(|e| e.to_string()),
        None => Err("Search index not initialized".to_string()),
    }
}

#[tauri::command]
fn get_default_ignored_patterns() -> Vec<String> {
    DEFAULT_IGNORED_DIRS.iter().map(|s| s.to_string()).collect()
}

// UI helper commands - wrap Tauri plugins for consistent invoke-based API

#[tauri::command]
async fn open_folder_dialog(
    app: AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    // Run blocking dialog on a separate thread to avoid blocking the async runtime
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app.dialog().file().set_can_create_directories(true);

        if let Some(path) = default_path {
            builder = builder.set_directory(path);
        }

        builder.blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("Dialog task failed: {}", e))?;

    Ok(result.map(|p| p.to_string()))
}

#[tauri::command]
async fn open_in_file_manager(path: String) -> Result<(), String> {
    let path_buf = PathBuf::from(&path);
    if !path_buf.exists() || !path_buf.is_dir() {
        return Err("Path does not exist or is not a directory".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "windows")]
    {
        let windows_path = path.replace("/", "\\");
        std::process::Command::new("explorer")
            .arg(&windows_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        return Err("Unsupported platform".to_string());
    }

    Ok(())
}

#[tauri::command]
async fn open_url_safe(url: String) -> Result<(), String> {
    // Validate URL scheme - only allow http, https, mailto
    let parsed = url::Url::parse(&url).map_err(|e| format!("Invalid URL: {}", e))?;

    match parsed.scheme() {
        "http" | "https" | "mailto" => {}
        scheme => {
            return Err(format!(
                "URL scheme '{}' is not allowed. Only http, https, and mailto are permitted.",
                scheme
            ))
        }
    }

    // Use system opener
    open::that(&url).map_err(|e| format!("Failed to open URL: {}", e))
}

// Git commands - run blocking git operations off the main thread

#[tauri::command]
async fn git_is_available() -> bool {
    tauri::async_runtime::spawn_blocking(git::is_available)
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn git_get_status(state: State<'_, AppState>) -> Result<git::GitStatus, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                git::get_status(&PathBuf::from(path))
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitStatus::default()),
    }
}

#[tauri::command]
async fn git_init_repo(state: State<'_, AppState>) -> Result<(), String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone().ok_or("Notes folder not set")?
    };

    tauri::async_runtime::spawn_blocking(move || {
        git::git_init(&PathBuf::from(folder))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_commit(message: String, state: State<'_, AppState>) -> Result<git::GitResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                git::commit_all(&PathBuf::from(path), &message)
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitResult {
            success: false,
            message: None,
            error: Some("Notes folder not set".to_string()),
        }),
    }
}

#[tauri::command]
async fn git_push(state: State<'_, AppState>) -> Result<git::GitResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                git::push(&PathBuf::from(path))
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitResult {
            success: false,
            message: None,
            error: Some("Notes folder not set".to_string()),
        }),
    }
}

#[tauri::command]
async fn git_fetch(state: State<'_, AppState>) -> Result<git::GitResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                git::fetch(&PathBuf::from(path))
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitResult {
            success: false,
            message: None,
            error: Some("Notes folder not set".to_string()),
        }),
    }
}

#[tauri::command]
async fn git_pull(state: State<'_, AppState>) -> Result<git::GitResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                git::pull(&PathBuf::from(path))
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitResult {
            success: false,
            message: None,
            error: Some("Notes folder not set".to_string()),
        }),
    }
}

#[tauri::command]
async fn git_add_remote(url: String, state: State<'_, AppState>) -> Result<git::GitResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                git::add_remote(&PathBuf::from(path), &url)
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitResult {
            success: false,
            message: None,
            error: Some("Notes folder not set".to_string()),
        }),
    }
}

#[tauri::command]
async fn git_set_remote_url(url: String, state: State<'_, AppState>) -> Result<git::GitResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                git::set_remote_url(&PathBuf::from(path), &url)
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitResult {
            success: false,
            message: None,
            error: Some("Notes folder not set".to_string()),
        }),
    }
}

#[tauri::command]
async fn git_remove_remote(state: State<'_, AppState>) -> Result<git::GitResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                git::remove_remote(&PathBuf::from(path))
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitResult {
            success: false,
            message: None,
            error: Some("Notes folder not set".to_string()),
        }),
    }
}

#[tauri::command]
async fn git_push_with_upstream(state: State<'_, AppState>) -> Result<git::GitResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone()
    };

    match folder {
        Some(path) => {
            tauri::async_runtime::spawn_blocking(move || {
                // Get current branch first
                let status = git::get_status(&PathBuf::from(&path));
                match status.current_branch {
                    Some(branch) => {
                        if !branch
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))
                        {
                            return git::GitResult {
                                success: false,
                                message: None,
                                error: Some("Invalid branch name".to_string()),
                            };
                        }
                        git::push_with_upstream(&PathBuf::from(&path), &branch)
                    }
                    None => git::GitResult {
                        success: false,
                        message: None,
                        error: Some("No current branch found".to_string()),
                    },
                }
            })
            .await
            .map_err(|e| e.to_string())
        }
        None => Ok(git::GitResult {
            success: false,
            message: None,
            error: Some("Notes folder not set".to_string()),
        }),
    }
}

// Expand PATH with common CLI install locations so spawned tools work even when launched from GUI
fn get_expanded_path() -> String {
    let system_path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            if !profile.is_empty() {
                let p = PathBuf::from(&profile);
                dirs.push(p.join(".local").join("bin"));
                dirs.push(p.join(".bun").join("bin"));
                dirs.push(p.join(".volta").join("bin"));
            }
        }
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.is_empty() {
                dirs.push(PathBuf::from(&appdata).join("npm"));
            }
        }
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            if !local_appdata.is_empty() {
                dirs.push(PathBuf::from(&local_appdata).join("Programs").join("Ollama"));
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let home = std::env::var("HOME").unwrap_or_default();
        if !home.is_empty() {
            // Prefer well-known static locations (e.g. ~/.local/bin for native CLI installs)
            dirs.push(PathBuf::from(format!("{home}/.bun/bin")));
            dirs.push(PathBuf::from(format!("{home}/.volta/bin")));
            dirs.push(PathBuf::from(format!("{home}/.local/bin")));
            dirs.push(PathBuf::from("/usr/local/bin"));
            dirs.push(PathBuf::from("/opt/homebrew/bin"));

            // Scan nvm/fnm/mise node version dirs containing a bin/ folder
            let candidate_dirs = [
                format!("{home}/.nvm/versions/node"),
                format!("{home}/.fnm/node-versions"),
                format!("{home}/.local/share/mise/installs/node"),
            ];
            for base in &candidate_dirs {
                if let Ok(entries) = std::fs::read_dir(base) {
                    for entry in entries.flatten() {
                        let bin_path = entry.path().join("bin");
                        if bin_path.exists() {
                            dirs.push(bin_path);
                        }
                    }
                }
            }
        }
    }

    dirs.extend(std::env::split_paths(&system_path));
    std::env::join_paths(dirs)
        .map(|joined| joined.to_string_lossy().into_owned())
        .unwrap_or_else(|_| system_path.to_string_lossy().into_owned())
}

/// Create a `Command` that hides the console window on Windows.
fn no_window_cmd(program: &str) -> std::process::Command {
    let cmd = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = cmd;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        cmd
    }
    #[cfg(not(target_os = "windows"))]
    {
        cmd
    }
}

fn check_cli_exists(command_name: &str, path: &str) -> Result<bool, String> {
    let which_cmd = if cfg!(target_os = "windows") {
        "where"
    } else {
        "which"
    };

    let check_output = no_window_cmd(which_cmd)
        .arg(command_name)
        .env("PATH", path)
        .output()
        .map_err(|e| format!("Failed to check for {} CLI: {}", command_name, e))?;

    Ok(check_output.status.success())
}

/// Marker comment embedded in CLI wrapper scripts installed by Gatuto.
/// Used to identify and validate our own wrapper before modifying or removing it.
#[cfg(target_os = "macos")]
const GATUTO_CLI_MARKER: &str = "# GATUTO_CLI_WRAPPER";

/// Returns the path where the CLI script should be installed (macOS only).
/// Checks PATH for Homebrew bin first, then falls back to architecture detection.
/// Apple Silicon: /opt/homebrew/bin/gatuto
/// Intel: /usr/local/bin/gatuto
#[cfg(target_os = "macos")]
fn cli_target_path() -> PathBuf {
    // Check if the user's PATH contains /opt/homebrew/bin (Homebrew on Apple Silicon)
    if let Ok(path_var) = std::env::var("PATH") {
        if path_var.split(':').any(|p| p == "/opt/homebrew/bin") {
            return PathBuf::from("/opt/homebrew/bin/gatuto");
        }
    }
    // Fall back to architecture detection
    if std::env::consts::ARCH == "aarch64" {
        return PathBuf::from("/opt/homebrew/bin/gatuto");
    }
    PathBuf::from("/usr/local/bin/gatuto")
}

#[tauri::command]
fn get_cli_status() -> Result<CliStatus, String> {
    #[cfg(not(target_os = "macos"))]
    return Ok(CliStatus { supported: false, installed: false, path: None });

    #[cfg(target_os = "macos")]
    {
        let target = cli_target_path();
        if !target.exists() && target.symlink_metadata().is_err() {
            return Ok(CliStatus { supported: true, installed: false, path: None });
        }
        // Verify this is our wrapper (has marker) and points to the current binary
        let content = std::fs::read_to_string(&target).unwrap_or_default();
        if !content.contains(GATUTO_CLI_MARKER) {
            // Foreign binary at this path — don't claim it as ours
            return Ok(CliStatus { supported: true, installed: false, path: None });
        }
        let current_exe = std::env::current_exe()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        if !current_exe.is_empty() && !content.contains(&current_exe) {
            // Our wrapper but points to a moved/deleted binary — needs reinstall
            return Ok(CliStatus { supported: true, installed: false, path: None });
        }
        Ok(CliStatus {
            supported: true,
            installed: true,
            path: Some(target.to_string_lossy().into_owned()),
        })
    }
}

#[tauri::command]
fn install_cli() -> Result<String, String> {
    #[cfg(not(target_os = "macos"))]
    return Err("CLI install is only supported on macOS".to_string());

    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;

        let target = cli_target_path();

        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directory {}: {}", parent.display(), e))?;
        }

        if target.exists() || target.symlink_metadata().is_ok() {
            // Only remove if it's our wrapper (contains marker)
            let content = std::fs::read_to_string(&target).unwrap_or_default();
            if !content.contains(GATUTO_CLI_MARKER) {
                return Err(format!(
                    "A different 'gatuto' command already exists at {}. Remove it manually to install the Gatuto CLI.",
                    target.display()
                ));
            }
            std::fs::remove_file(&target)
                .map_err(|e| format!("Failed to remove existing file: {}", e))?;
        }

        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Cannot find exe path: {}", e))?;

        // Shell-escape the exe path using single quotes to prevent
        // interpretation of $, `, ", and other metacharacters.
        let exe_str = exe_path.to_string_lossy();
        let escaped_exe = format!("'{}'", exe_str.replace('\'', "'\\''"));

        // Write a wrapper script that launches the binary in the background so
        // the terminal is not blocked waiting for the GUI app to exit.
        let script = format!(
            "#!/bin/sh\n{}\nnohup {} \"$@\" >/dev/null 2>&1 &\n",
            GATUTO_CLI_MARKER,
            escaped_exe
        );
        std::fs::write(&target, script.as_bytes())
            .map_err(|e| format!("Failed to write CLI script: {}", e))?;

        let mut perms = std::fs::metadata(&target)
            .map_err(|e| format!("Failed to read permissions: {}", e))?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&target, perms)
            .map_err(|e| format!("Failed to set permissions: {}", e))?;

        Ok(target.to_string_lossy().into_owned())
    }
}

#[tauri::command]
fn uninstall_cli() -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    return Ok(());

    #[cfg(target_os = "macos")]
    {
        let target = cli_target_path();
        if target.exists() || target.symlink_metadata().is_ok() {
            let content = std::fs::read_to_string(&target).unwrap_or_default();
            if !content.contains(GATUTO_CLI_MARKER) {
                return Err(format!(
                    "File at {} was not installed by Gatuto. Refusing to remove.",
                    target.display()
                ));
            }
            std::fs::remove_file(&target)
                .map_err(|e| format!("Failed to remove CLI script: {}", e))?;
        }
        Ok(())
    }
}

#[tauri::command]
async fn ai_check_claude_cli() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = get_expanded_path();
        check_cli_exists("claude", &path)
    })
    .await
    .map_err(|e| format!("Failed to check Claude CLI: {}", e))?
}

#[tauri::command]
async fn ai_check_codex_cli() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = get_expanded_path();
        check_cli_exists("codex", &path)
    })
    .await
    .map_err(|e| format!("Failed to check Codex CLI: {}", e))?
}

#[tauri::command]
async fn ai_check_opencode_cli() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = get_expanded_path();
        check_cli_exists("opencode", &path)
    })
    .await
    .map_err(|e| format!("Failed to check OpenCode CLI: {}", e))?
}

/// Shared AI CLI execution: spawns `command` with `args`, writes `stdin_input` to stdin,
/// and returns the result with a 5-minute timeout.
async fn execute_ai_cli(
    cli_name: &str,
    command: String,
    args: Vec<String>,
    stdin_input: String,
    not_found_msg: String,
    current_dir: Option<String>,
    extra_env: Option<Vec<(String, String)>>,
) -> Result<AiExecutionResult, String> {
    use std::io::Write;
    use std::process::{Child, Stdio};

    let cli_name = cli_name.to_string();
    let timeout_duration = std::time::Duration::from_secs(300);
    let shared_child: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(None));
    let child_for_task = Arc::clone(&shared_child);
    let cli_name_task = cli_name.clone();

    let mut task = tauri::async_runtime::spawn_blocking(move || {
        // Blocking I/O: expand PATH and check CLI exists
        let path = get_expanded_path();
        match check_cli_exists(&command, &path) {
            Ok(false) => {
                return AiExecutionResult {
                    success: false,
                    output: String::new(),
                    error: Some(not_found_msg),
                };
            }
            Err(e) => {
                return AiExecutionResult {
                    success: false,
                    output: String::new(),
                    error: Some(e),
                };
            }
            Ok(true) => {}
        }

        let mut cmd = no_window_cmd(&command);
        cmd.env("PATH", &path);
        if let Some(dir) = &current_dir {
            cmd.current_dir(dir);
        }
        if let Some(env_pairs) = &extra_env {
            for (key, value) in env_pairs {
                cmd.env(key, value);
            }
        }
        for arg in &args {
            cmd.arg(arg);
        }
        let process = match cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(p) => p,
            Err(e) => {
                return AiExecutionResult {
                    success: false,
                    output: String::new(),
                    error: Some(format!("Failed to execute {}: {}", cli_name_task, e)),
                };
            }
        };

        // Store process in shared state so the timeout handler can kill it.
        // We only take individual I/O handles below — the Child stays in the
        // mutex so it remains reachable for kill().
        if let Ok(mut guard) = child_for_task.lock() {
            *guard = Some(process);
        } else {
            return AiExecutionResult {
                success: false,
                output: String::new(),
                error: Some(format!("Failed to lock {} process handle", cli_name_task)),
            };
        }

        // Take stdin handle (briefly locks then releases)
        let stdin_handle = child_for_task
            .lock()
            .ok()
            .and_then(|mut g| g.as_mut().and_then(|p| p.stdin.take()));

        if let Some(mut stdin) = stdin_handle {
            if let Err(e) = stdin.write_all(stdin_input.as_bytes()) {
                if let Ok(mut g) = child_for_task.lock() {
                    if let Some(ref mut p) = *g {
                        let _ = p.kill();
                        let _ = p.wait();
                    }
                }
                return AiExecutionResult {
                    success: false,
                    output: String::new(),
                    error: Some(format!("Failed to write to {} stdin: {}", cli_name_task, e)),
                };
            }
            // stdin dropped here — closes the pipe
        } else {
            if let Ok(mut g) = child_for_task.lock() {
                if let Some(ref mut p) = *g {
                    let _ = p.kill();
                    let _ = p.wait();
                }
            }
            return AiExecutionResult {
                success: false,
                output: String::new(),
                error: Some(format!("Failed to open stdin for {}", cli_name_task)),
            };
        }

        // Take stdout/stderr handles so we can read without holding the lock.
        // This allows the timeout handler to lock the mutex and kill the process.
        let stdout_handle = child_for_task
            .lock()
            .ok()
            .and_then(|mut g| g.as_mut().and_then(|p| p.stdout.take()));
        let stderr_handle = child_for_task
            .lock()
            .ok()
            .and_then(|mut g| g.as_mut().and_then(|p| p.stderr.take()));

        use std::io::Read;

        let mut stdout_str = String::new();
        if let Some(mut out) = stdout_handle {
            let _ = out.read_to_string(&mut stdout_str);
        }

        let mut stderr_str = String::new();
        if let Some(mut err) = stderr_handle {
            let _ = err.read_to_string(&mut stderr_str);
        }

        // Collect exit status — process has exited after stdout/stderr close
        let success = child_for_task
            .lock()
            .ok()
            .and_then(|mut g| g.as_mut().and_then(|p| p.wait().ok()))
            .map(|s| s.success())
            .unwrap_or(false);

        // Strip ANSI escape sequences from output (e.g. Ollama progress spinners)
        let ansi_re = regex::Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\].*?\x07").unwrap();
        let stdout_clean = ansi_re.replace_all(&stdout_str, "").to_string();
        let stderr_clean = ansi_re.replace_all(&stderr_str, "").trim().to_string();

        if success {
            AiExecutionResult {
                success: true,
                output: stdout_clean,
                error: None,
            }
        } else {
            AiExecutionResult {
                success: false,
                output: stdout_clean,
                error: Some(stderr_clean),
            }
        }
    });

    let result = match tokio::time::timeout(timeout_duration, &mut task).await {
        Ok(join_result) => {
            join_result.map_err(|e| format!("Failed to join {} blocking task: {}", cli_name, e))?
        }
        Err(_) => {
            // Kill through the shared handle — the Child is still in the mutex
            // because the blocking task only takes I/O handles, not the Child.
            // This sends SIGKILL, which closes the pipes and unblocks the reads.
            if let Ok(mut guard) = shared_child.lock() {
                if let Some(ref mut process) = *guard {
                    let _ = process.kill();
                }
            }

            match tokio::time::timeout(std::time::Duration::from_secs(5), task).await {
                Ok(join_result) => {
                    if let Err(e) = join_result {
                        return Err(format!(
                            "Failed to join {} blocking task after timeout: {}",
                            cli_name, e
                        ));
                    }
                }
                Err(_) => {
                    return Err(format!(
                        "{} CLI timed out and failed to exit after kill signal",
                        cli_name
                    ));
                }
            }

            AiExecutionResult {
                success: false,
                output: String::new(),
                error: Some(format!("{} CLI timed out after 5 minutes", cli_name)),
            }
        }
    };

    Ok(result)
}

#[tauri::command]
async fn ai_execute_claude(
    file_path: String,
    prompt: String,
    state: State<'_, AppState>,
) -> Result<AiExecutionResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone().ok_or("Notes folder not set")?
    };
    let path = PathBuf::from(&file_path);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    if !ext.eq_ignore_ascii_case("md") && !ext.eq_ignore_ascii_case("markdown") {
        return Err("AI editing is only supported for markdown files".to_string());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "Invalid file path".to_string())?;
    let notes_root = PathBuf::from(&folder)
        .canonicalize()
        .map_err(|_| "Invalid notes folder".to_string())?;
    if !canonical.starts_with(&notes_root) {
        return Err("File must be within notes folder".to_string());
    }

    execute_ai_cli(
        "Claude",
        "claude".to_string(),
        vec![
            canonical.to_string_lossy().to_string(),
            "--dangerously-skip-permissions".to_string(),
            "--print".to_string(),
        ],
        prompt,
        "Claude CLI not found. Please install it from https://claude.ai/code".to_string(),
        None,
        None,
    )
    .await
}

#[tauri::command]
async fn ai_execute_codex(file_path: String, prompt: String) -> Result<AiExecutionResult, String> {
    let stdin_input = format!(
        "Edit only this markdown file: {file_path}\n\
         Apply the user's instructions below directly to that file.\n\
         Do not create, delete, rename, or modify any other files.\n\
         User instructions:\n\
         {prompt}"
    );

    execute_ai_cli(
        "Codex",
        "codex".to_string(),
        vec![
            "exec".to_string(),
            "--skip-git-repo-check".to_string(),
            "--dangerously-bypass-approvals-and-sandbox".to_string(),
            "-".to_string(),
        ],
        stdin_input,
        "Codex CLI not found. Please install it from https://github.com/openai/codex".to_string(),
        None,
        None,
    )
    .await
}

#[tauri::command]
async fn ai_execute_opencode(
    file_path: String,
    prompt: String,
    state: State<'_, AppState>,
) -> Result<AiExecutionResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone().ok_or("Notes folder not set")?
    };
    let path = PathBuf::from(&file_path);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    if !ext.eq_ignore_ascii_case("md") && !ext.eq_ignore_ascii_case("markdown") {
        return Err("AI editing is only supported for markdown files".to_string());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "Invalid file path".to_string())?;
    let notes_root = PathBuf::from(&folder)
        .canonicalize()
        .map_err(|_| "Invalid notes folder".to_string())?;
    if !canonical.starts_with(&notes_root) {
        return Err("File must be within notes folder".to_string());
    }

    let run_prompt = format!(
        "Edit the attached markdown file in place.\n\
         Do not create, delete, rename, or modify any other files.\n\
         User instructions:\n\
         {}",
        prompt
    );

    execute_ai_cli(
        "OpenCode",
        "opencode".to_string(),
        vec![
            "run".to_string(),
            "--file".to_string(),
            canonical.to_string_lossy().to_string(),
            "--".to_string(),
            run_prompt,
        ],
        String::new(),
        "OpenCode CLI not found. Please install it from https://opencode.ai".to_string(),
        Some(notes_root.to_string_lossy().to_string()),
        Some(vec![
            (
                "OPENCODE_PERMISSION".to_string(),
                r#"{"*":"allow","bash":"deny","task":"deny","webfetch":"deny","websearch":"deny","codesearch":"deny","skill":"deny","external_directory":"deny","doom_loop":"deny"}"#.to_string(),
            ),
        ]),
    )
    .await
}

#[tauri::command]
async fn ai_check_ollama_cli() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = get_expanded_path();
        check_cli_exists("ollama", &path)
    })
    .await
    .map_err(|e| format!("Failed to check Ollama CLI: {}", e))?
}

#[tauri::command]
async fn ai_execute_ollama(
    file_path: String,
    prompt: String,
    model: String,
    state: State<'_, AppState>,
) -> Result<AiExecutionResult, String> {
    let folder = {
        let app_config = state.app_config.read().expect("app_config read lock");
        app_config.notes_folder.clone().ok_or("Notes folder not set")?
    };
    let path = PathBuf::from(&file_path);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    if !ext.eq_ignore_ascii_case("md") && !ext.eq_ignore_ascii_case("markdown") {
        return Err("AI editing is only supported for markdown files".to_string());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "Invalid file path".to_string())?;
    let notes_root = PathBuf::from(&folder)
        .canonicalize()
        .map_err(|_| "Invalid notes folder".to_string())?;
    if !canonical.starts_with(&notes_root) {
        return Err("File must be within notes folder".to_string());
    }

    // Read the current file content
    let file_content = tokio::fs::read_to_string(&canonical)
        .await
        .map_err(|e| format!("Failed to read file: {}", e))?;

    let stdin_input = format!(
        "You are a markdown editor. Edit the markdown content below according to the user's instructions.\n\
         Return ONLY the complete edited markdown content.\n\
         Do NOT include any explanation, commentary, or code fences around the output.\n\
         Do NOT add ```markdown or ``` wrappers.\n\n\
         Current markdown content:\n{file_content}\n\n\
         User instructions:\n{prompt}"
    );

    // Use the model provided (frontend reads from settings, defaults to "qwen3:8b")
    let trimmed = model.trim();
    let model_name = if trimmed.is_empty() {
        "qwen3:8b".to_string()
    } else {
        trimmed.to_string()
    };

    // Check if the model is available locally before running (skip for cloud models)
    if !model_name.contains("cloud") {
        let mn = model_name.clone();
        let available = tauri::async_runtime::spawn_blocking(move || {
            let path = get_expanded_path();
            let mut cmd = no_window_cmd("ollama");
            cmd.env("PATH", &path);
            cmd.args(["show", &mn]);
            cmd.stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            match cmd.status() {
                Ok(status) => status.success(),
                Err(_) => false,
            }
        })
        .await
        .unwrap_or(false);

        if !available {
            return Ok(AiExecutionResult {
                success: false,
                output: String::new(),
                error: Some(format!(
                    "Model '{}' is not installed. Run: ollama pull {}",
                    model_name, model_name
                )),
            });
        }
    }

    let result = execute_ai_cli(
        "Ollama",
        "ollama".to_string(),
        vec!["run".to_string(), model_name.clone()],
        stdin_input,
        "Ollama CLI not found. Please install it from https://ollama.com".to_string(),
        None,
        None,
    )
    .await?;

    // Improve error messages for common Ollama failures
    if !result.success {
        if let Some(ref err) = result.error {
            let err_lower = err.to_lowercase();
            if err_lower.contains("file does not exist")
                || err_lower.contains("pull model manifest")
                || err_lower.contains("model not found")
                || err_lower.contains("model does not exist")
            {
                return Ok(AiExecutionResult {
                    success: false,
                    output: String::new(),
                    error: Some(format!(
                        "Model '{}' not found. Run `ollama pull {}` in your terminal to download it.",
                        model_name, model_name
                    )),
                });
            }
            if err.contains("401") || err.contains("Unauthorized") {
                return Ok(AiExecutionResult {
                    success: false,
                    output: String::new(),
                    error: Some("Authentication required. Run `ollama login` in your terminal to sign in.".to_string()),
                });
            }
        }
    }

    // If successful, write the output back to the file
    if result.success {
        let edited_content = result.output.trim().to_string();
        if edited_content.is_empty() {
            return Ok(AiExecutionResult {
                success: false,
                output: String::new(),
                error: Some("Ollama returned empty output. Please try again.".to_string()),
            });
        }
        tokio::fs::write(&canonical, edited_content.as_bytes())
            .await
            .map_err(|e| format!("Failed to write edited file: {}", e))?;

        Ok(AiExecutionResult {
            success: true,
            output: "Note edited successfully with Ollama.".to_string(),
            error: None,
        })
    } else {
        Ok(result)
    }
}

/// Open a markdown file in the main window.
/// If the file is already inside a linked folder, select it there.
/// Otherwise, automatically link its parent folder first, then select it in the main window.
fn try_select_in_notes_folder(app: &AppHandle, path: &Path) -> bool {
    let state = match app.try_state::<AppState>() {
        Some(s) => s,
        None => return false,
    };

    let canonical_file = match path.canonicalize() {
        Ok(f) => f,
        Err(_) => return false,
    };

    // Check if the file is already inside any linked folder
    let matched = {
        let app_config = state.app_config.read().expect("app_config read lock");
        find_linked_folder_for_path(&app_config, &canonical_file)
    };

    // If not in any linked folder, auto-link its parent folder
    let (linked_folder, is_primary) = match matched {
        Some(m) => m,
        None => {
            let parent = match path.parent() {
                Some(p) if p.is_dir() => p,
                _ => return false,
            };
            match ensure_folder_linked(app, &state, parent) {
                Ok(res) => res,
                Err(_) => return false,
            }
        }
    };

    let canonical_folder = match PathBuf::from(&linked_folder.path).canonicalize() {
        Ok(d) => d,
        Err(_) => return false,
    };

    let ignored_dirs = {
        let settings = state.settings.read().expect("settings read lock");
        get_effective_ignored_dirs(&settings)
    };

    let rel_id = match id_from_abs_path(&canonical_folder, &canonical_file, &ignored_dirs) {
        Some(id) => id,
        None => return false,
    };
    let note_id = make_note_id(&linked_folder.id, is_primary, &rel_id);

    {
        let mut pending = state.pending_note_id.lock().expect("pending_note_id mutex");
        *pending = Some(note_id.clone());
    }
    let _ = app.emit_to("main", "select-note", note_id);
    if let Some(main_window) = app.get_webview_window("main") {
        let _ = main_window.show();
        let _ = main_window.set_focus();
    }
    true
}

#[tauri::command]
fn take_pending_note_id(state: State<AppState>) -> Option<String> {
    let mut pending = state.pending_note_id.lock().expect("pending_note_id mutex");
    pending.take()
}

#[tauri::command]
fn get_linked_folders(state: State<AppState>) -> Vec<LinkedFolder> {
    let app_config = state.app_config.read().expect("app_config read lock");
    app_config.linked_folders.clone()
}

#[tauri::command]
fn link_folder(
    app: AppHandle,
    path: String,
    state: State<AppState>,
) -> Result<LinkedFolder, String> {
    let normalized = normalize_notes_folder_path(&path)?;
    let (linked, _) = ensure_folder_linked(&app, &state, &normalized)?;
    Ok(linked)
}

#[tauri::command]
fn unlink_folder(
    app: AppHandle,
    folder_id: String,
    state: State<AppState>,
) -> Result<(), String> {
    let (index_folders, was_primary) = {
        let mut app_config = state.app_config.write().expect("app_config write lock");
        if app_config.linked_folders.len() <= 1 {
            return Err("Cannot unlink the only remaining folder".to_string());
        }

        let target = app_config
            .linked_folders
            .iter()
            .find(|lf| lf.id == folder_id)
            .cloned()
            .ok_or("Linked folder not found")?;

        let was_primary = app_config
            .notes_folder
            .as_deref()
            .map(|p| paths_match(Path::new(p), Path::new(&target.path)))
            .unwrap_or(false);

        app_config.linked_folders.retain(|lf| lf.id != folder_id);

        if was_primary {
            app_config.notes_folder = app_config.linked_folders.first().map(|lf| lf.path.clone());
        }

        // Remove notes belonging to this folder from projects and project groups
        let prefix = format!("{}::", folder_id);
        for proj in &mut app_config.projects {
            proj.note_ids.retain(|nid| !nid.starts_with(&prefix));
            proj.linked_folder_ids.retain(|fid| fid != &folder_id);
            for grp in &mut proj.groups {
                grp.note_ids.retain(|nid| !nid.starts_with(&prefix));
            }
        }

        save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
        (collect_index_folders(&app_config), was_primary)
    };

    // Refresh file watcher
    if let Ok(watcher_state) = setup_file_watcher(
        app.clone(),
        index_folders.clone(),
        Arc::clone(&state.debounce_map),
    ) {
        let mut fw = state.file_watcher.lock().expect("file watcher mutex");
        *fw = Some(watcher_state);
    }

    // Re-sync search index in background
    {
        let mut index = state.search_index.lock().expect("search index mutex");
        *index = None;
    }
    let ignored_dirs = {
        let settings = state.settings.read().expect("settings read lock");
        get_effective_ignored_dirs(&settings)
    };
    spawn_search_index_init(app.clone(), index_folders, ignored_dirs, was_primary);

    let _ = app.emit("linked-folders-changed", ());
    Ok(())
}

#[tauri::command]
fn open_file_in_workspace(
    app: AppHandle,
    path: String,
    state: State<AppState>,
) -> Result<String, String> {
    let file_path = PathBuf::from(&path);
    if !file_path.is_file() {
        return Err(format!("File not found: {}", path));
    }
    if !is_markdown_extension(&file_path) {
        return Err("Only markdown (.md, .markdown) files are supported".to_string());
    }

    let canonical_file = file_path
        .canonicalize()
        .map_err(|e| format!("Invalid file path: {}", e))?;

    let matched = {
        let app_config = state.app_config.read().expect("app_config read lock");
        find_linked_folder_for_path(&app_config, &canonical_file)
    };

    let (linked_folder, is_primary) = match matched {
        Some(m) => m,
        None => {
            let parent = file_path
                .parent()
                .ok_or("Cannot determine file's parent folder")?;
            ensure_folder_linked(&app, &state, parent)?
        }
    };

    let canonical_folder = PathBuf::from(&linked_folder.path)
        .canonicalize()
        .map_err(|e| format!("Invalid folder path: {}", e))?;

    let ignored_dirs = {
        let settings = state.settings.read().expect("settings read lock");
        get_effective_ignored_dirs(&settings)
    };

    let rel_id = id_from_abs_path(&canonical_folder, &canonical_file, &ignored_dirs)
        .ok_or("Could not resolve note ID for this file")?;
    Ok(make_note_id(&linked_folder.id, is_primary, &rel_id))
}

#[tauri::command]
fn get_projects(state: State<AppState>) -> Vec<Project> {
    let app_config = state.app_config.read().expect("app_config read lock");
    app_config.projects.clone()
}

#[tauri::command]
fn create_project(
    app: AppHandle,
    name: String,
    color: Option<String>,
    state: State<AppState>,
) -> Result<Project, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Project name cannot be empty".to_string());
    }
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let project = Project {
        id: format!("proj-{}", timestamp),
        name: trimmed.to_string(),
        color,
        note_ids: Vec::new(),
        groups: Vec::new(),
        linked_folder_ids: Vec::new(),
    };

    let mut app_config = state.app_config.write().expect("app_config write lock");
    app_config.projects.push(project.clone());
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(project)
}

#[tauri::command]
fn rename_project(
    app: AppHandle,
    project_id: String,
    name: String,
    state: State<AppState>,
) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Project name cannot be empty".to_string());
    }
    let mut app_config = state.app_config.write().expect("app_config write lock");
    let proj = app_config
        .projects
        .iter_mut()
        .find(|p| p.id == project_id)
        .ok_or("Project not found")?;
    proj.name = trimmed.to_string();
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn delete_project(
    app: AppHandle,
    project_id: String,
    state: State<AppState>,
) -> Result<(), String> {
    let mut app_config = state.app_config.write().expect("app_config write lock");
    app_config.projects.retain(|p| p.id != project_id);
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn assign_note_to_project(
    app: AppHandle,
    note_id: String,
    project_id: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    let mut app_config = state.app_config.write().expect("app_config write lock");
    apply_assign_notes_to_project(&mut app_config, &[note_id], project_id.as_deref(), None)?;
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn assign_notes_to_project(
    app: AppHandle,
    note_ids: Vec<String>,
    project_id: Option<String>,
    group_id: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    let mut app_config = state.app_config.write().expect("app_config write lock");
    apply_assign_notes_to_project(
        &mut app_config,
        &note_ids,
        project_id.as_deref(),
        group_id.as_deref(),
    )?;
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn create_project_group(
    app: AppHandle,
    project_id: String,
    name: String,
    state: State<AppState>,
) -> Result<ProjectGroup, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Group name cannot be empty".to_string());
    }
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let group = ProjectGroup {
        id: format!("grp-{}", timestamp),
        name: trimmed.to_string(),
        note_ids: Vec::new(),
    };
    let mut app_config = state.app_config.write().expect("app_config write lock");
    let proj = app_config
        .projects
        .iter_mut()
        .find(|p| p.id == project_id)
        .ok_or("Project not found")?;
    proj.groups.push(group.clone());
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(group)
}

#[tauri::command]
fn rename_project_group(
    app: AppHandle,
    project_id: String,
    group_id: String,
    name: String,
    state: State<AppState>,
) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Group name cannot be empty".to_string());
    }
    let mut app_config = state.app_config.write().expect("app_config write lock");
    let proj = app_config
        .projects
        .iter_mut()
        .find(|p| p.id == project_id)
        .ok_or("Project not found")?;
    let grp = proj
        .groups
        .iter_mut()
        .find(|g| g.id == group_id)
        .ok_or("Group not found")?;
    grp.name = trimmed.to_string();
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn delete_project_group(
    app: AppHandle,
    project_id: String,
    group_id: String,
    state: State<AppState>,
) -> Result<(), String> {
    let mut app_config = state.app_config.write().expect("app_config write lock");
    let proj = app_config
        .projects
        .iter_mut()
        .find(|p| p.id == project_id)
        .ok_or("Project not found")?;
    if let Some(pos) = proj.groups.iter().position(|g| g.id == group_id) {
        let removed = proj.groups.remove(pos);
        // Keep notes in the project root when deleting a group
        for nid in removed.note_ids {
            if !proj.note_ids.contains(&nid) {
                proj.note_ids.push(nid);
            }
        }
    }
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn move_group_to_project(
    app: AppHandle,
    source_project_id: String,
    group_id: String,
    target_project_id: String,
    state: State<AppState>,
) -> Result<(), String> {
    if source_project_id == target_project_id {
        return Ok(());
    }
    let mut app_config = state.app_config.write().expect("app_config write lock");
    let src_proj = app_config
        .projects
        .iter_mut()
        .find(|p| p.id == source_project_id)
        .ok_or("Source project not found")?;
    let pos = src_proj
        .groups
        .iter()
        .position(|g| g.id == group_id)
        .ok_or("Group not found")?;
    let group = src_proj.groups.remove(pos);

    let dst_proj = app_config
        .projects
        .iter_mut()
        .find(|p| p.id == target_project_id)
        .ok_or("Target project not found")?;
    dst_proj.groups.push(group);
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn merge_group_into_group(
    app: AppHandle,
    source_project_id: String,
    source_group_id: String,
    target_project_id: String,
    target_group_id: String,
    state: State<AppState>,
) -> Result<(), String> {
    if source_project_id == target_project_id && source_group_id == target_group_id {
        return Ok(());
    }
    let mut app_config = state.app_config.write().expect("app_config write lock");
    let src_proj = app_config
        .projects
        .iter_mut()
        .find(|p| p.id == source_project_id)
        .ok_or("Source project not found")?;
    let pos = src_proj
        .groups
        .iter()
        .position(|g| g.id == source_group_id)
        .ok_or("Source group not found")?;
    let removed = src_proj.groups.remove(pos);

    let dst_proj = app_config
        .projects
        .iter_mut()
        .find(|p| p.id == target_project_id)
        .ok_or("Target project not found")?;
    let dst_grp = dst_proj
        .groups
        .iter_mut()
        .find(|g| g.id == target_group_id)
        .ok_or("Target group not found")?;
    for nid in removed.note_ids {
        if !dst_grp.note_ids.contains(&nid) {
            dst_grp.note_ids.push(nid);
        }
    }
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn assign_folder_to_project(
    app: AppHandle,
    folder_target: String,
    project_id: Option<String>,
    group_id: Option<String>,
    state: State<AppState>,
) -> Result<usize, String> {
    // Collect all note IDs matching this folder (either a linked folder root or a subfolder)
    let matching_ids: Vec<String> = {
        let cache = state.notes_cache.read().expect("cache read lock");
        if let Some(root_fid) = folder_target.strip_prefix("__linked__:") {
            cache
                .values()
                .filter(|n| n.folder_id == root_fid)
                .map(|n| n.id.clone())
                .collect()
        } else if folder_target.is_empty() {
            // Primary root folder (all notes without "::")
            cache
                .values()
                .filter(|n| !n.id.contains("::"))
                .map(|n| n.id.clone())
                .collect()
        } else if folder_target.ends_with("::") {
            // Secondary linked folder root
            cache
                .values()
                .filter(|n| n.id.starts_with(&folder_target))
                .map(|n| n.id.clone())
                .collect()
        } else {
            // Subfolder inside primary or secondary folder
            let prefix = format!("{}/", folder_target);
            cache
                .values()
                .filter(|n| n.id.starts_with(&prefix))
                .map(|n| n.id.clone())
                .collect()
        }
    };

    let count = matching_ids.len();
    let mut app_config = state.app_config.write().expect("app_config write lock");
    apply_assign_notes_to_project(
        &mut app_config,
        &matching_ids,
        project_id.as_deref(),
        group_id.as_deref(),
    )?;

    // Record linked folder association if it's a root linked folder
    if let Some(root_fid) = folder_target.strip_prefix("__linked__:") {
        for proj in &mut app_config.projects {
            proj.linked_folder_ids.retain(|f| f != root_fid);
        }
        if let Some(ref pid) = project_id {
            if let Some(proj) = app_config.projects.iter_mut().find(|p| &p.id == pid) {
                if !proj.linked_folder_ids.iter().any(|f| f == root_fid) {
                    proj.linked_folder_ids.push(root_fid.to_string());
                }
            }
        }
    }

    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(count)
}

#[tauri::command]
fn get_sidebar_sort(state: State<AppState>) -> (String, String) {
    let app_config = state.app_config.read().expect("app_config read lock");
    let sort_by = app_config
        .sidebar_sort_by
        .clone()
        .unwrap_or_else(|| "modified".to_string());
    let sort_dir = app_config
        .sidebar_sort_dir
        .clone()
        .unwrap_or_else(|| "desc".to_string());
    (sort_by, sort_dir)
}

#[tauri::command]
fn set_sidebar_sort(
    app: AppHandle,
    sort_by: String,
    sort_dir: String,
    state: State<AppState>,
) -> Result<(), String> {
    if !matches!(sort_by.as_str(), "modified" | "created" | "alpha") {
        return Err("Invalid sort_by value".to_string());
    }
    if !matches!(sort_dir.as_str(), "asc" | "desc") {
        return Err("Invalid sort_dir value".to_string());
    }
    let mut app_config = state.app_config.write().expect("app_config write lock");
    app_config.sidebar_sort_by = Some(sort_by);
    app_config.sidebar_sort_dir = Some(sort_dir);
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_sidebar_group_by(state: State<AppState>) -> String {
    let app_config = state.app_config.read().expect("app_config read lock");
    app_config
        .sidebar_group_by
        .clone()
        .unwrap_or_else(|| "folders".to_string())
}

#[tauri::command]
fn set_sidebar_group_by(
    app: AppHandle,
    mode: String,
    state: State<AppState>,
) -> Result<(), String> {
    let valid = matches!(mode.as_str(), "folders" | "projects" | "both");
    if !valid {
        return Err("Invalid sidebar grouping mode".to_string());
    }
    let mut app_config = state.app_config.write().expect("app_config write lock");
    app_config.sidebar_group_by = Some(mode);
    save_app_config(&app, &app_config).map_err(|e| e.to_string())?;
    Ok(())
}

/// Check if a file extension is a supported markdown extension.
fn is_markdown_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| {
            let lower = s.to_ascii_lowercase();
            lower == "md" || lower == "markdown"
        })
        .unwrap_or(false)
}

// Preview mode: create a lightweight window for editing a single file
fn create_preview_window(app: &AppHandle, file_path: &str) -> Result<(), String> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut hasher = DefaultHasher::new();
    file_path.hash(&mut hasher);
    let label = format!("preview-{:x}", hasher.finish());

    // If window already exists for this file, focus it
    if let Some(window) = app.get_webview_window(&label) {
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }

    // Extract filename for the window title
    let filename = PathBuf::from(file_path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Preview".to_string());

    let encoded_path = urlencoding::encode(file_path);
    let url = format!("index.html?mode=preview&file={}", encoded_path);

    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title(format!("{} — Gatuto", filename))
        .inner_size(800.0, 600.0)
        .min_inner_size(400.0, 300.0)
        .resizable(true)
        .decorations(true);

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    let window = builder
        .build()
        .map_err(|e| format!("Failed to create preview window: {}", e))?;

    // Focus the preview window so it appears on top of the main window.
    // Use a short delay because during cold start the main window may steal
    // focus after its WebView finishes loading.
    let win = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        let _ = win.set_focus();
    });

    Ok(())
}

#[tauri::command]
fn open_file_preview(app: AppHandle, path: String) -> Result<(), String> {
    let file_path = PathBuf::from(&path);
    if !file_path.exists() {
        return Err(format!("File not found: {}", path));
    }

    if !try_select_in_notes_folder(&app, &file_path) {
        create_preview_window(&app, &path)?;
    }
    Ok(())
}

// Handle CLI arguments: open .md files in preview mode.
// Returns true if a standalone preview window was created (file outside notes folder).
fn handle_cli_args(app: &AppHandle, args: &[String], cwd: &str) -> bool {
    let mut opened_file = false;
    let mut opened_preview = false;

    for arg in args.iter().skip(1) {
        // Skip flags
        if arg.starts_with('-') {
            continue;
        }

        let path = if PathBuf::from(arg).is_absolute() {
            PathBuf::from(arg)
        } else {
            PathBuf::from(cwd).join(arg)
        };

        if is_markdown_extension(&path) && path.is_file() {
            opened_file = true;
            if !try_select_in_notes_folder(app, &path)
                && create_preview_window(app, &path.to_string_lossy()).is_ok()
            {
                opened_preview = true;
            }
        } else if path.is_dir() {
            let canonical = path.canonicalize().unwrap_or(path.clone());
            let state = app.state::<AppState>();
            // Full initialization: directory creation, write-access check,
            // asset-scope update, config/settings persist, and search-index rebuild
            match initialize_notes_folder(app, &canonical, &state) {
                Ok(normalized_path) => {
                    // Emit event for when app is already running (single-instance)
                    let _ = app.emit("set-notes-folder", normalized_path);
                    opened_file = true;
                }
                Err(e) => {
                    eprintln!("Failed to initialize notes folder {:?}: {}", canonical, e);
                }
            }
            if let Some(main_window) = app.get_webview_window("main") {
                let _ = main_window.show();
                let _ = main_window.set_focus();
            }
        }
    }

    // If no files were opened, show and focus the main window
    if !opened_file {
        if let Some(main_window) = app.get_webview_window("main") {
            let _ = main_window.show();
            let _ = main_window.set_focus();
        }
    }

    opened_preview
}

// On macOS, WKWebView reads per-app preferences from NSUserDefaults to decide
// whether to show the spelling underline and apply auto-correct in contenteditable
// regions. These keys default to off for new bundle IDs, which is why a fresh
// Tauri app gets neither the red underline nor auto-replace even when the HTML
// `spellcheck`/`autocorrect` attributes are set. Seed missing WebKit preferences
// before the webview is constructed; existing user-toggled values still win.
#[cfg(target_os = "macos")]
fn enable_webview_spellcheck_defaults() {
    use objc2_foundation::{NSString, NSUserDefaults};

    let keys = [
        "WebContinuousSpellCheckingEnabled",
        "WebGrammarCheckingEnabled",
        "WebAutomaticSpellingCorrectionEnabled",
    ];

    let defaults = NSUserDefaults::standardUserDefaults();
    for key in keys {
        let key = NSString::from_str(key);
        if defaults.objectForKey(&key).is_none() {
            defaults.setBool_forKey(true, &key);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    enable_webview_spellcheck_defaults();

    let app = tauri::Builder::default()
        // Single-instance: forward CLI args from subsequent launches to the running instance
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            handle_cli_args(app, &args, &cwd);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Load app config on startup (contains notes folder path)
            let mut app_config = load_app_config(app.handle());

            // Normalize legacy/invalid saved paths (e.g. file:// URI from older builds)
            if let Some(saved_path) = app_config.notes_folder.clone() {
                match normalize_notes_folder_path(&saved_path) {
                    Ok(normalized) if normalized.is_dir() => {
                        let normalized_str = normalized.to_string_lossy().into_owned();
                        if normalized_str != saved_path {
                            app_config.notes_folder = Some(normalized_str);
                            let _ = save_app_config(app.handle(), &app_config);
                        }
                    }
                    Ok(normalized) => {
                        // Path is structurally valid but not currently a directory
                        // (e.g., unmounted drive). Preserve the user's preference.
                        eprintln!("Notes folder not found (may be temporarily unavailable): {:?}", normalized);
                    }
                    Err(_) => {
                        app_config.notes_folder = None;
                        let _ = save_app_config(app.handle(), &app_config);
                    }
                }
            }

            // Ensure linked_folders is populated and consistent with notes_folder
            if ensure_linked_folders(&mut app_config) {
                let _ = save_app_config(app.handle(), &app_config);
            }

            // Load per-folder settings if notes folder is set
            let settings = if let Some(ref folder) = app_config.notes_folder {
                load_settings(folder)
            } else {
                Settings::default()
            };

            let ignored_dirs = get_effective_ignored_dirs(&settings);
            let index_folders = collect_index_folders(&app_config);
            let asset_dirs: Vec<String> = app_config
                .linked_folders
                .iter()
                .map(|lf| lf.path.clone())
                .collect();

            let state = AppState {
                app_config: RwLock::new(app_config),
                settings: RwLock::new(settings),
                notes_cache: RwLock::new(HashMap::new()),
                file_watcher: Mutex::new(None),
                search_index: Mutex::new(None),
                debounce_map: Arc::new(Mutex::new(HashMap::new())),
                pending_note_id: Mutex::new(None),
            };
            app.manage(state);

            // Add all linked folders to asset protocol scope so images can be served
            for dir in &asset_dirs {
                let _ = app.asset_protocol_scope().allow_directory(dir, true);
            }

            // Initialize/sync search index in the background so window startup is never blocked
            if !index_folders.is_empty() {
                spawn_search_index_init(
                    app.handle().clone(),
                    index_folders,
                    ignored_dirs,
                    false,
                );
            }

            // Handle CLI args on first launch; determine whether to show the main window.
            // When a standalone preview is opened (file outside the notes folder) and the
            // notes folder is already configured, the main window is closed so users only
            // see the preview. When no notes folder is configured yet, the main window is
            // always shown so new users can complete onboarding via the FolderPicker.
            let args: Vec<String> = std::env::args().collect();
            let opened_preview = if args.len() > 1 {
                let cwd = std::env::current_dir()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                handle_cli_args(app.handle(), &args, &cwd)
            } else {
                false
            };

            if let Some(main_window) = app.get_webview_window("main") {
                let has_notes_folder = app
                    .state::<AppState>()
                    .app_config
                    .read()
                    .expect("app_config read lock")
                    .notes_folder
                    .is_some();

                if opened_preview && has_notes_folder {
                    // Existing user: notes folder is configured and a standalone preview
                    // was opened. Close the hidden main window so only the preview is visible.
                    let _ = main_window.hide();
                } else {
                    // Show the main window when:
                    // - No standalone preview was opened (normal launch), OR
                    // - No notes folder is configured yet (new user needs FolderPicker
                    //   for onboarding, even if a preview is also showing).
                    let _ = main_window.show();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // Handle drag-and-drop of .md files onto any window
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let app = window.app_handle();
                for path in paths {
                    if is_markdown_extension(path)
                        && path.is_file()
                        && !try_select_in_notes_folder(app, path)
                    {
                        let _ = create_preview_window(app, &path.to_string_lossy());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_notes_folder,
            set_notes_folder,
            list_notes,
            read_note,
            save_note,
            delete_note,
            create_note,
            list_folders,
            create_folder,
            delete_folder,
            rename_folder,
            move_note,
            move_folder,
            get_settings,
            update_settings,
            update_git_enabled,
            preview_note_name,
            write_file,
            search_notes,
            start_file_watcher,
            rebuild_search_index,
            get_default_ignored_patterns,
            copy_to_clipboard,
            copy_image_to_assets,
            save_clipboard_image,
            save_diagram_svg,
            read_diagram_svg,
            open_folder_dialog,
            open_in_file_manager,
            open_url_safe,
            git_is_available,
            git_get_status,
            git_init_repo,
            git_commit,
            git_push,
            git_fetch,
            git_pull,
            git_add_remote,
            git_set_remote_url,
            git_remove_remote,
            git_push_with_upstream,
            ai_check_claude_cli,
            ai_check_codex_cli,
            ai_check_opencode_cli,
            ai_check_ollama_cli,
            ai_execute_claude,
            ai_execute_codex,
            ai_execute_opencode,
            ai_execute_ollama,
            read_file_direct,
            save_file_direct,
            import_file_to_folder,
            open_file_preview,
            take_pending_note_id,
            get_linked_folders,
            link_folder,
            unlink_folder,
            open_file_in_workspace,
            get_projects,
            create_project,
            rename_project,
            delete_project,
            assign_note_to_project,
            assign_notes_to_project,
            assign_folder_to_project,
            create_project_group,
            rename_project_group,
            delete_project_group,
            move_group_to_project,
            merge_group_into_group,
            get_sidebar_group_by,
            set_sidebar_group_by,
            get_sidebar_sort,
            set_sidebar_sort,
            install_cli,
            uninstall_cli,
            get_cli_status,
            set_title_bar_theme,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // Use .run() callback to handle macOS "Open With" file events
    // RunEvent::Opened is macOS-only in Tauri v2
    app.run(|_app_handle, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    if is_markdown_extension(&path)
                        && path.is_file()
                        && !try_select_in_notes_folder(_app_handle, &path)
                    {
                        let _ = create_preview_window(_app_handle, &path.to_string_lossy());
                    }
                }
            }
        }
    });
}

#[cfg(target_os = "windows")]
mod windows_title_bar {
    use tauri::WebviewWindow;

    #[allow(non_snake_case)]
    mod dwm {
        pub const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
        pub const DWMWA_CAPTION_COLOR: u32 = 35;
        pub const DWMWA_BORDER_COLOR: u32 = 34;

        extern "system" {
            pub fn DwmSetWindowAttribute(
                hwnd: isize,
                attr: u32,
                value: *const std::ffi::c_void,
                size: u32,
            ) -> i32;
        }
    }

    pub fn apply_title_bar_theme(window: &WebviewWindow, is_dark: bool, rgb: (u8, u8, u8)) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = hwnd.0 as isize;

        // Windows COLORREF is little-endian 0x00BBGGRR
        let (r, g, b) = rgb;
        let caption_color: u32 =
            ((b as u32) << 16) | ((g as u32) << 8) | (r as u32);

        unsafe {
            let set_attr = |attr: u32, value: *const std::ffi::c_void, size: u32| {
                let _ = dwm::DwmSetWindowAttribute(hwnd, attr, value, size);
            };

            let dark_mode: i32 = if is_dark { 1 } else { 0 };
            set_attr(
                dwm::DWMWA_USE_IMMERSIVE_DARK_MODE,
                &dark_mode as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<i32>() as u32,
            );
            set_attr(
                dwm::DWMWA_CAPTION_COLOR,
                &caption_color as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            set_attr(
                dwm::DWMWA_BORDER_COLOR,
                &caption_color as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

#[tauri::command]
fn set_title_bar_theme(
    app: AppHandle,
    is_dark: bool,
    r: u8,
    g: u8,
    b: u8,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        for (label, window) in app.webview_windows() {
            if label == "main" || label.starts_with("preview-") {
                windows_title_bar::apply_title_bar_theme(&window, is_dark, (r, g, b));
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, is_dark, r, g, b);
    }
    Ok(())
}
