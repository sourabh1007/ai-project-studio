/**
 * Shared icon set. These wrap `lucide-react` — a modern, consistent line-icon
 * package — behind small local components so the rest of the app keeps a stable
 * import surface (`size`, `className`, and a few behavioural props) regardless
 * of the underlying icon library.
 */
import type { ComponentType } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Bold,
  Bot,
  BrainCircuit,
  Bug,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleStop,
  CircleUserRound,
  ClipboardCheck,
  Clock,
  Code,
  Coins,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileDown,
  FileText,
  Files,
  Folder,
  FolderGit2,
  FolderInput,
  GitBranch,
  GitCompareArrows,
  GitPullRequest,
  Workflow,
  Boxes,
  FileDiff,
  Undo2,
  Rows2,
  ExternalLink,
  GitCommitHorizontal,
  GripVertical,
  Gauge,
  History,
  Info,
  Italic,
  KeyRound,
  Layers,
  Link2,
  List,
  ListChecks,
  LocateFixed,
  LogIn,
  LogOut,
  MessageSquarePlus,
  Palette,
  PanelRightOpen,
  Power,
  Maximize2,
  Minimize2,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelRightClose,
  Columns2,
  Pencil,
  PenLine,
  PictureInPicture,
  PictureInPicture2,
  Play,
  Plug,
  Plus,
  Pause,
  Quote,
  Radar,
  RefreshCw,
  RotateCcw,
  Rocket,
  ScanSearch,
  ScrollText,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquareCode,
  Strikethrough,
  Sun,
  Tag,
  Timer,
  Terminal,
  Trash2,
  Type,
  Upload,
  WandSparkles,
  Wrench,
  X,
  type LucideProps,
} from 'lucide-react';

type IconProps = { size?: number; className?: string };

const STROKE = 1.75;

export function ProviderIcon({ providerId, size = 20 }: { providerId: string; size?: number }) {
  const Icon = providerId === 'copilot' ? AiChatIcon : providerId === 'claude' ? AiIcon : SessionIcon;
  return <Icon size={size} />;
}

export function ChevronIcon({
  size = 16,
  open = false,
  className,
}: IconProps & { open?: boolean }) {
  return (
    <ChevronRight
      size={size}
      strokeWidth={STROKE}
      className={className}
      style={{
        transform: open ? 'rotate(90deg)' : 'none',
        transition: 'transform var(--transition-med)',
      }}
      aria-hidden
    />
  );
}

function makeIcon(Component: ComponentType<LucideProps>) {
  return function Icon({ size = 16, className }: IconProps) {
    return (
      <Component
        size={size}
        strokeWidth={STROKE}
        className={className}
        aria-hidden
      />
    );
  };
}

export const PencilIcon = makeIcon(Pencil);
export const PlusIcon = makeIcon(Plus);
export const LocateIcon = makeIcon(LocateFixed);
export const TrashIcon = makeIcon(Trash2);
export const WarningIcon = makeIcon(AlertTriangle);
export const AdministratorIcon = makeIcon(ShieldCheck);
export const ImportIcon = makeIcon(Download);
export const CheckIcon = makeIcon(Check);
export const CloseIcon = makeIcon(X);
export const ExpandIcon = makeIcon(Maximize2);
export const RestoreIcon = makeIcon(Minimize2);
export const PopOutIcon = makeIcon(PictureInPicture2);
export const PopInIcon = makeIcon(PictureInPicture);
export const CollapseSidebarIcon = makeIcon(PanelLeftClose);
export const CollapseRightPanelIcon = makeIcon(PanelRightClose);
export const SplitViewIcon = makeIcon(Columns2);
export const UnifiedViewIcon = makeIcon(Rows2);
export const BranchIcon = makeIcon(GitBranch);
export const CompareIcon = makeIcon(GitCompareArrows);
export const ChangesIcon = makeIcon(FileDiff);
export const UndoIcon = makeIcon(Undo2);
export const ExternalLinkIcon = makeIcon(ExternalLink);
export const CommitIcon = makeIcon(GitCommitHorizontal);
export const CircleIcon = makeIcon(Circle);
export const ClockIcon = makeIcon(Clock);
export const RefreshIcon = makeIcon(RefreshCw);
export const RestartIcon = makeIcon(RotateCcw);
export const MoreIcon = makeIcon(MoreHorizontal);
export const SearchIcon = makeIcon(Search);
export const PauseIcon = makeIcon(Pause);
export const PlayIcon = makeIcon(Play);
export const StopIcon = makeIcon(Square);

// Navigation icons.
export const FilesIcon = makeIcon(Files);
export const RepoIcon = makeIcon(FolderGit2);
export const FolderIcon = makeIcon(Folder);
export const SessionIcon = makeIcon(Terminal);
export const MoveIcon = makeIcon(FolderInput);
export const DragHandleIcon = makeIcon(GripVertical);
export const PullRequestIcon = makeIcon(GitPullRequest);
export const GraphIcon = makeIcon(Workflow);
export const ProjectsIcon = makeIcon(Boxes);
export const PrReviewIcon = makeIcon(ScanSearch);
export const AutomationIcon = makeIcon(Radar);
export const PlannerIcon = makeIcon(ListChecks);
export const CalendarIcon = makeIcon(Calendar);
export const ChevronLeftIcon = makeIcon(ChevronLeft);
export const ChevronRightIcon = makeIcon(ChevronRight);
export const ChevronDownIcon = makeIcon(ChevronDown);
export const SettingsIcon = makeIcon(Settings2);
export const SunIcon = makeIcon(Sun);
export const MoonIcon = makeIcon(Moon);

// Section / settings icons.
export const InfoIcon = makeIcon(Info);
export const WorkspaceContextIcon = makeIcon(Layers);
export const ConfigIcon = makeIcon(SlidersHorizontal);
export const AdvancedIcon = makeIcon(Wrench);
export const LogsIcon = makeIcon(ScrollText);

// Dashboard section icons.
export const OverviewIcon = makeIcon(Gauge);
export const UsageIcon = makeIcon(Coins);
export const ArrowUpIcon = makeIcon(ArrowUp);
export const ArrowDownIcon = makeIcon(ArrowDown);
export const ActivityIcon = makeIcon(Activity);
export const TimeIcon = makeIcon(Timer);
export const HistoryIcon = makeIcon(History);
export const SummaryIcon = makeIcon(ScrollText);
export const FileIcon = makeIcon(FileText);

// Skills / AI icons.
export const SkillsIcon = makeIcon(Sparkles);
export const AiIcon = makeIcon(Sparkles);
export const AiMagicIcon = makeIcon(WandSparkles);
export const IntelligenceIcon = makeIcon(BrainCircuit);
export const LaunchIcon = makeIcon(Rocket);
export const SignInIcon = makeIcon(LogIn);
export const SignOutIcon = makeIcon(LogOut);
export const AccountIcon = makeIcon(CircleUserRound);
export const PaletteIcon = makeIcon(Palette);
export const FontIcon = makeIcon(Type);
export const AuthKeyIcon = makeIcon(KeyRound);
export const PowerIcon = makeIcon(Power);
export const BugBashIcon = makeIcon(Bug);
export const AiChatIcon = makeIcon(Bot);
export const SendIcon = makeIcon(Send);
export const McpIcon = makeIcon(Plug);
export const ToolsIcon = makeIcon(Wrench);
export const InstructionSkillIcon = makeIcon(BookOpen);
export const TaskPlanSkillIcon = makeIcon(ListChecks);
export const TagIcon = makeIcon(Tag);
export const ExportIcon = makeIcon(Download);
export const CopyIcon = makeIcon(Copy);
export const BoldIcon = makeIcon(Bold);
export const ItalicIcon = makeIcon(Italic);
export const StrikethroughIcon = makeIcon(Strikethrough);
export const InlineCodeIcon = makeIcon(Code);
export const CodeBlockIcon = makeIcon(SquareCode);
export const LinkIcon = makeIcon(Link2);
export const BulletListIcon = makeIcon(List);
export const QuoteIcon = makeIcon(Quote);
export const WriteIcon = makeIcon(PenLine);
export const PreviewIcon = makeIcon(Eye);
export const DownloadMarkdownIcon = makeIcon(FileDown);
export const DownloadHtmlIcon = makeIcon(FileCode2);
export const UploadIcon = makeIcon(Upload);

// Review action icons.
export const CommentIcon = makeIcon(MessageSquarePlus);
export const DispositionIcon = makeIcon(ClipboardCheck);
export const CancelRunIcon = makeIcon(CircleStop);
export const OpenBesideIcon = makeIcon(PanelRightOpen);
