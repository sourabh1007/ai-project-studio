import type { IdeCapabilityDefinition } from './ide-control-contract.js';

const VIEWS = ['workspace', 'planner', 'skills', 'mcp', 'automations', 'usage', 'agents', 'settings'] as const;
const CHANGE_VIEWS = ['changes', 'pr', 'change-graph', 'code-graph'] as const;

/**
 * Every IDE feature the console can drive. Adding a hook means adding an entry
 * here and a handler in the UI's IDE command host; each entry automatically
 * gets an on/off switch in Settings and a typed tool in the Studio MCP server.
 */
export const IDE_CAPABILITIES: readonly IdeCapabilityDefinition[] = [
  {
    id: 'get_context', title: 'Read session context', category: 'context', backend: true,
    description: 'Return this session\'s folder, feature, branch, pull request and the files it created or edited.',
    params: {},
  },
  {
    id: 'describe_screen', title: 'Describe the IDE screen', category: 'context',
    description: 'Return what the IDE is showing: the active page, open tabs and the selected tab.',
    params: {},
  },
  {
    id: 'navigate', title: 'Switch page', category: 'navigation',
    description: 'Switch the IDE to a page.',
    params: { view: { type: 'string', description: 'Page to show.', required: true, enum: VIEWS } },
  },
  {
    id: 'toggle_sidebar', title: 'Show or hide the sidebar', category: 'navigation',
    description: 'Show or hide the workspace sidebar. Omit "open" to toggle.',
    params: { open: { type: 'boolean', description: 'true to show, false to hide.' } },
  },
  {
    id: 'open_settings', title: 'Open Settings', category: 'navigation',
    description: 'Open the Settings page, optionally at a section.',
    params: { section: { type: 'string', description: 'Section name to scroll to, for example "Metasessions".' } },
  },
  {
    id: 'open_file', title: 'Open a file', category: 'files',
    description: 'Open a file in the IDE as a live view beside the console. Rendered files (HTML, Markdown, SVG, images) show a preview; others show their text. Paths may be absolute or relative to the session folder.',
    params: {
      path: { type: 'string', description: 'File path.', required: true },
      mode: { type: 'string', description: 'preview (rendered) or source.', enum: ['preview', 'source'] },
      popOut: { type: 'boolean', description: 'Open it in its own window.' },
    },
  },
  {
    id: 'reveal_file', title: 'Show a file in Explorer', category: 'files',
    description: 'Show a file or folder in the operating system\'s file manager.',
    params: { path: { type: 'string', description: 'File or folder path.', required: true } },
  },
  {
    id: 'open_url', title: 'Open a web page', category: 'files',
    description: 'Open an http(s) link in the default browser.',
    params: { url: { type: 'string', description: 'http or https URL.', required: true } },
  },
  {
    id: 'open_session_changes', title: 'Open session changes', category: 'sessions',
    description: 'Open this session\'s changes: the working-changes review, the pull request preview, the Change graph or the Code graph.',
    params: { view: { type: 'string', description: 'Which view to open.', enum: CHANGE_VIEWS } },
  },
  {
    id: 'notify', title: 'Show a notification', category: 'sessions',
    description: 'Show a short notification in the IDE.',
    params: {
      message: { type: 'string', description: 'Text to show.', required: true },
      level: { type: 'string', description: 'Severity.', enum: ['info', 'success', 'warning', 'error'] },
    },
  },
  {
    id: 'start_review', title: 'Start a PR review', category: 'reviews',
    description: 'Open the Review Board for a feature (this session\'s feature by default) and start a review.',
    params: { featureId: { type: 'string', description: 'Feature id; defaults to this session\'s feature.' } },
  },
  {
    id: 'create_planner_task', title: 'Create a Task Tracker task', category: 'planner',
    description: 'Add a task to the Task Tracker.',
    params: {
      title: { type: 'string', description: 'Task title.', required: true },
      description: { type: 'string', description: 'Task details.' },
    },
  },
  {
    id: 'set_theme', title: 'Change the theme', category: 'appearance',
    description: 'Switch the IDE between light, dark and system themes.',
    params: { mode: { type: 'string', description: 'Theme.', required: true, enum: ['light', 'dark', 'system'] } },
  },
  {
    id: 'set_metasession_pool_size', title: 'Resize the metasession pool', category: 'metasessions',
    description: 'Change how many warm metasessions are kept ready.',
    params: { size: { type: 'number', description: 'Number of warm metasessions (0-32).', required: true } },
  },
];
