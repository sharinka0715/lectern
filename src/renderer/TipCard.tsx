import type { CSSProperties } from "react";
import { Clock, Info, Keyboard, RotateCw, type LucideIcon } from "lucide-react";

/**
 * A hover card with structure, for figures that a few plain lines cram together (the status bar's context, cache and
 * usage windows): a title row with its figure, sections of meters (a label and figure over a bar), facts (a label and
 * its value) and sentences, and notes in small print. An element carries it as JSON in `data-tip-card` (`tip()`'s third
 * argument), beside the plain `data-tip-detail` text that says the same; <TooltipHost/> draws the card.
 */
export type TipLevel = "low" | "mid" | "warn" | "high";
export type TipIcon = "reset" | "clock" | "info" | "key";
export interface TipMeter {
  kind: "meter";
  label: string;
  /** The figure beside the label: "71%", or a time left. */
  value: string;
  /** The filled share, 0–100; absent: no bar (the figure is not known). */
  percent?: number;
  level?: TipLevel;
  /** A small pill after the label ("current model"). */
  badge?: string;
  /** Muted text after the label ("about 400,000 tokens"). */
  detail?: string;
  /** Lines under the bar: an optional icon, the text, muted text after it, and text at the far end (when it resets,
   * how long until then, what is left). */
  foot?: { text: string; icon?: TipIcon; muted?: string; end?: string }[];
  /** The bar's accessible name. */
  name: string;
}
export interface TipFact { kind: "fact"; label: string; value: string }
export interface TipText { kind: "text"; text: string; icon?: TipIcon; tone?: "muted" | "warn" }
export type TipItem = TipMeter | TipFact | TipText;
export interface TipSection { items: TipItem[] }
export interface TipCardData {
  title: string;
  /** The figure the status bar shows, large on the title row. */
  value?: string;
  level?: TipLevel;
  /** Where the figures come from, under the title. */
  subtitle?: string;
  sections: TipSection[];
  notes?: string[];
}

const icons: Record<TipIcon, LucideIcon> = { reset: RotateCw, clock: Clock, info: Info, key: Keyboard };
const Icon = ({ name }: { name?: TipIcon }) => {
  const Shape = name && icons[name];
  return Shape ? <Shape size={11} aria-hidden="true" className="tip-icon" /> : null;
};

function Meter({ item }: { item: TipMeter }) {
  const percent = item.percent === undefined ? undefined : Math.min(100, Math.max(0, item.percent));
  if (!item.label && percent === undefined && !item.foot?.length) return null;
  return <div className="tip-meter" data-level={item.level}>
    {/* Without a label the card's title row carries the figure. */}
    {item.label && <div className="tip-meter-head">
      <span className="tip-meter-label">
        <span>{item.label}</span>
        {item.badge && <span className="tip-badge">{item.badge}</span>}
        {item.detail && <span className="tip-meter-detail">{item.detail}</span>}
      </span>
      <span className="tip-meter-value">{item.value}</span>
    </div>}
    {percent !== undefined && <div className="tip-meter-track" role="meter" aria-label={item.name} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={percent} aria-valuetext={item.value}>
      <span className="tip-meter-fill" style={{ "--meter": `${percent}%` } as CSSProperties} />
    </div>}
    {item.foot?.map((line, index) => <p key={index} className="tip-meter-foot">
      <Icon name={line.icon} /><span>{line.text}</span>{line.muted && <span className="tip-muted">{line.muted}</span>}
      {line.end && <span className="tip-meter-end">{line.end}</span>}
    </p>)}
  </div>;
}

function Item({ item }: { item: TipItem }) {
  if (item.kind === "meter") return <Meter item={item} />;
  if (item.kind === "fact") return <p className="tip-fact"><span>{item.label}</span><span>{item.value}</span></p>;
  return <p className="tip-text" data-tone={item.tone}><Icon name={item.icon} /><span>{item.text}</span></p>;
}

export function TipCard({ card }: { card: TipCardData }) {
  return <>
    <div className="tip-head">
      <strong>{card.title}</strong>
      {card.value && <span className="tip-head-value" data-level={card.level}>{card.value}</span>}
    </div>
    {card.subtitle && <p className="tip-subtitle">{card.subtitle}</p>}
    {card.sections.filter(section => section.items.length).map((section, index) => <section key={index} className="tip-section">
      {section.items.map((item, at) => <Item key={at} item={item} />)}
    </section>)}
    {!!card.notes?.length && <div className="tip-notes">{card.notes.map((note, index) => <p key={index}>{note}</p>)}</div>}
  </>;
}

/** A setting's card (model, effort): its name and value on the title row, what it does, where the value comes from, and
 * how to change it in small print. Empty lines are left out. */
export function settingCard(name: string, value: string | undefined, lines: string[], source?: string, change?: string): TipCardData {
  return { title: name, value, sections: [{ items: [
    ...lines.filter(Boolean).map(text => ({ kind: "text", text } as const)),
    ...source ? [{ kind: "text", text: source, icon: "info", tone: "muted" } as const] : [],
  ] }], notes: change ? [change] : [] };
}

/** The card an element carries, or undefined when it carries none or a malformed one. */
export function readTipCard(json: string | undefined): TipCardData | undefined {
  if (!json) return;
  try {
    const card = JSON.parse(json) as TipCardData;
    return typeof card?.title === "string" && Array.isArray(card.sections) ? card : undefined;
  } catch { return; }
}
