import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import {
  Bell,
  Brain,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  Clock3,
  FileClock,
  Inbox,
  LayoutGrid,
  LockKeyhole,
  MessageSquareText,
  PlugZap,
  Search,
  ShieldCheck,
  X
} from "lucide-react";
import type {
  Citation,
  Confidence,
  ConnectionHealth,
  LiveWorkItem,
  WorkspaceSummary
} from "@cobrain/contracts";

export interface ButtonProps {
  children: ReactNode;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  icon?: ReactNode;
  disabled?: boolean;
  type?: "button" | "submit";
  onClick?: () => void;
}

export function Button({
  children,
  variant = "secondary",
  size = "md",
  icon,
  disabled,
  type = "button",
  onClick
}: ButtonProps) {
  return (
    <button
      className={`cb-button cb-button--${variant} cb-button--${size}`}
      disabled={disabled}
      onClick={onClick}
      type={type}
    >
      {icon ? <span className="cb-button__icon">{icon}</span> : null}
      <span>{children}</span>
    </button>
  );
}

export interface CardProps {
  children: ReactNode;
  accent?: "forest" | "ochre" | "danger" | "info" | "neutral";
  className?: string;
}

export function Card({ children, accent = "neutral", className = "" }: CardProps) {
  return <section className={`cb-card cb-card--${accent} ${className}`}>{children}</section>;
}

export interface PillProps {
  children: ReactNode;
  tone?: "forest" | "ochre" | "danger" | "info" | "neutral" | "outline";
  icon?: ReactNode;
}

export function Pill({ children, tone = "neutral", icon }: PillProps) {
  return (
    <span className={`cb-pill cb-pill--${tone}`}>
      {icon ? <span className="cb-pill__icon">{icon}</span> : null}
      {children}
    </span>
  );
}

export interface StatusBadgeProps {
  health?: ConnectionHealth;
  status?: "fresh" | "stale" | "degraded" | "unknown" | "pending" | "blocked" | "ready";
}

export function StatusBadge({ health, status }: StatusBadgeProps) {
  const key = health ?? status ?? "ready";
  const map: Record<string, { label: string; tone: PillProps["tone"]; icon: ReactNode }> = {
    connected: { label: "Connected", tone: "forest", icon: <CheckCircle2 size={14} /> },
    needs_attention: { label: "Needs attention", tone: "ochre", icon: <CircleAlert size={14} /> },
    recommended_gap: { label: "Recommended gap", tone: "outline", icon: <PlugZap size={14} /> },
    unavailable: { label: "Unavailable", tone: "neutral", icon: <CircleDashed size={14} /> },
    reconnecting: { label: "Reconnecting", tone: "info", icon: <Clock3 size={14} /> },
    fresh: { label: "Fresh", tone: "forest", icon: <CheckCircle2 size={14} /> },
    stale: { label: "Stale", tone: "ochre", icon: <Clock3 size={14} /> },
    degraded: { label: "Degraded", tone: "danger", icon: <CircleAlert size={14} /> },
    unknown: { label: "Unknown", tone: "neutral", icon: <CircleDashed size={14} /> },
    pending: { label: "Pending owner", tone: "ochre", icon: <Clock3 size={14} /> },
    blocked: { label: "Blocked", tone: "danger", icon: <CircleAlert size={14} /> },
    ready: { label: "Ready", tone: "forest", icon: <CheckCircle2 size={14} /> }
  };
  const item = map[key] ?? map.ready;
  return (
    <Pill tone={item.tone} icon={item.icon}>
      {item.label}
    </Pill>
  );
}

export function ConfidenceMeter({ confidence }: { confidence: Confidence }) {
  const width = `${Math.round(confidence.score * 100)}%`;
  return (
    <div className="cb-confidence" aria-label={`Confidence: ${confidence.label}`}>
      <div className="cb-confidence__track">
        <span className={`cb-confidence__bar cb-confidence__bar--${confidence.tone}`} style={{ width }} />
      </div>
      <div className="cb-confidence__copy">
        <strong>{confidence.label}</strong>
        <span>{Math.round(confidence.score * 100)}%</span>
      </div>
    </div>
  );
}

export function ProvenanceTrail({ citations }: { citations: Citation[] }) {
  return (
    <div className="cb-provenance" aria-label="Safe provenance">
      {citations.map((citation) => (
        <button className="cb-provenance__item" key={citation.id} type="button">
          <ShieldCheck size={14} />
          <span>{citation.title}</span>
          <ChevronRight size={13} />
        </button>
      ))}
    </div>
  );
}

export interface CommandSurfaceProps {
  title: string;
  subtitle: string;
  disabledReason?: string;
}

export function CommandSurface({ title, subtitle, disabledReason }: CommandSurfaceProps) {
  return (
    <section className="cb-command" aria-label="Command surface">
      <Search className="cb-command__icon" size={20} />
      <div>
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      <Button disabled icon={<LockKeyhole size={15} />} variant="secondary">
        {disabledReason ?? "Read-only"}
      </Button>
    </section>
  );
}

export interface DrawerProps {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose?: () => void;
}

export function Drawer({ open, title, children, onClose }: DrawerProps) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => {
      previousFocusRef.current?.focus();
    };
  }, [open]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      onClose?.();
    }
  };

  if (!open) return null;
  return (
    <div className="cb-drawer-shell" onKeyDown={handleKeyDown} role="presentation">
      <aside aria-label={title} aria-modal="true" className="cb-drawer" role="dialog">
        <header className="cb-drawer__header">
          <h2>{title}</h2>
          <button aria-label="Close drawer" className="cb-icon-button" onClick={onClose} ref={closeButtonRef} type="button">
            <X size={17} />
          </button>
        </header>
        <div className="cb-drawer__body">{children}</div>
      </aside>
    </div>
  );
}

export interface NavItem {
  label: string;
  path: string;
  badge?: number;
  health?: ConnectionHealth;
  icon: "command" | "connect" | "ask" | "brain" | "connections" | "ledger";
}

const navIcons: Record<NavItem["icon"], ReactNode> = {
  command: <LayoutGrid size={18} />,
  connect: <Inbox size={18} />,
  ask: <MessageSquareText size={18} />,
  brain: <Brain size={18} />,
  connections: <PlugZap size={18} />,
  ledger: <FileClock size={18} />
};

export interface AppShellProps {
  activePath: string;
  children: ReactNode;
  workspace: WorkspaceSummary;
  liveWorkItems: LiveWorkItem[];
  navItems: NavItem[];
  onOpenCommandPalette?: () => void;
  onOpenLiveWork?: () => void;
}

export function AppShell({
  activePath,
  children,
  workspace,
  liveWorkItems,
  navItems,
  onOpenCommandPalette,
  onOpenLiveWork
}: AppShellProps) {
  const activeWork = liveWorkItems.filter((item) => item.state === "working").length;
  const workspaceInitials = workspace.displayName
    .split(/[\s&]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");

  return (
    <div className="cb-shell">
      <header className="cb-appbar">
        <div className="cb-appbar__primary">
          <a className="cb-wordmark" href="/" aria-label="CoBrain Command Center">
            <span className="cb-wordmark__mark">C</span>
            <span>CoBrain</span>
          </a>
          <nav className="cb-nav" aria-label="Primary">
            {navItems.map((item) => {
              const active = activePath === item.path;
              return (
                <a className={`cb-nav__item ${active ? "is-active" : ""}`} href={item.path} key={item.path}>
                  <span className="cb-nav__icon">{navIcons[item.icon]}</span>
                  <span>{item.label}</span>
                  {item.badge ? <span className="cb-nav__badge">{item.badge}</span> : null}
                  {item.health ? <span className={`cb-nav__dot cb-nav__dot--${item.health}`} /> : null}
                </a>
              );
            })}
          </nav>
        </div>
        <div className="cb-appbar__actions">
          <button aria-label="Inspect live work queue" className="cb-live-work" onClick={onOpenLiveWork} type="button">
            <span className="cb-live-work__pulse" />
            {activeWork} working
          </button>
          <button aria-label="Notifications" className="cb-icon-button cb-appbar__icon" type="button">
            <Bell size={16} />
          </button>
          <button aria-label="Open command palette" className="cb-icon-button cb-appbar__icon cb-appbar__command-icon" onClick={onOpenCommandPalette} type="button">
            <Search size={16} />
          </button>
          <div className="cb-workspace">
            <span className="cb-workspace__mark">{workspaceInitials || "MS"}</span>
            <span>
              <strong>{workspace.displayName}</strong>
              <small>{workspace.ownerLabel}</small>
            </span>
          </div>
        </div>
      </header>
      <main className="cb-main">
        <div className="cb-content">{children}</div>
      </main>
    </div>
  );
}

export interface RoutePlaceholderProps {
  eyebrow: string;
  title: string;
  description: string;
  children?: ReactNode;
}

export function RoutePlaceholder({ eyebrow, title, description, children }: RoutePlaceholderProps) {
  return (
    <section className="cb-route">
      <div className="cb-route__header">
        <span className="cb-eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {children ? <div className="cb-route__grid">{children}</div> : null}
    </section>
  );
}
