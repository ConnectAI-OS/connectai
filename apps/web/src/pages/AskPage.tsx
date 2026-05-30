import { Link } from "react-router-dom";
import {
  ArrowRight,
  FileText,
  Globe2,
  ListChecks,
  Mail,
  Megaphone,
  ReceiptText,
  type LucideIcon
} from "lucide-react";

type ManualAccent = "forest" | "ochre" | "info";

interface ManualTask {
  title: string;
  subtitle: string;
  route: string;
  icon: LucideIcon;
  accent: ManualAccent;
  source: string;
}

const manualTasks: ManualTask[] = [
  {
    title: "Communication",
    subtitle: "Draft an email or customer reply",
    route: "/communication",
    icon: Mail,
    accent: "forest",
    source: "Gmail + Brain voice"
  },
  {
    title: "Create an invoice",
    subtitle: "Line items + deposit in Square",
    route: "/cash",
    icon: ReceiptText,
    accent: "ochre",
    source: "Square + Ledger"
  },
  {
    title: "Schedule a post/ad",
    subtitle: "Caption, creative, and timing",
    route: "/campaigns",
    icon: Megaphone,
    accent: "info",
    source: "Instagram + content calendar"
  },
  {
    title: "Update the website",
    subtitle: "Propose a change with preview",
    route: "/website",
    icon: Globe2,
    accent: "forest",
    source: "Website editor + Brain"
  },
  {
    title: "Summarize my week",
    subtitle: "What happened + what's next",
    route: "/operations",
    icon: ListChecks,
    accent: "info",
    source: "Calendar + Ledger + inbox"
  }
];

export function AskPage() {
  return (
    <section className="manual-page">
      <header className="manual-hero">
        <span className="cb-eyebrow">You can hand CoBrain work directly</span>
        <h1>Manual</h1>
        <p>
          CoBrain works both ways. It proposes work on its own, and you can start work yourself. Pick a workspace,
          give it a brief, and CoBrain drafts using your Brain. <strong>Nothing sends without your approval.</strong>
        </p>
      </header>

      <div aria-label="Manual tasks" className="manual-card-grid">
        {manualTasks.map((task) => {
          const Icon = task.icon;

          return (
            <Link className="manual-task-card" key={task.title} to={task.route}>
              <span className={`manual-task-card__icon manual-task-card__icon--${task.accent}`}>
                <Icon size={21} strokeWidth={1.9} />
              </span>
              <span className="manual-task-card__copy">
                <span className="manual-task-card__source">
                  <FileText size={12} />
                  {task.source}
                </span>
                <strong>{task.title}</strong>
                <small>{task.subtitle}</small>
              </span>
              <span className="manual-task-card__action">
                Start <ArrowRight size={14} />
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
