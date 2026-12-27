import type { ComputedScoutSlot } from "./chatReportFormatter";
import { PlayerScoutCard, type PlayerNoteEntry } from "./PlayerScoutCard";

export const TeamSideColumn = ({
  team,
  items,
  playerNotes,
  selectedSlotId,
  onSelectSlot,
}: {
  team: "blue" | "red";
  items: ComputedScoutSlot[];
  playerNotes: Record<string, PlayerNoteEntry>;
  selectedSlotId: string | null;
  onSelectSlot: (item: ComputedScoutSlot) => void;
}) => (
  <div className="flex min-h-0 flex-col gap-1.5">
    <div className="flex items-center justify-between gap-2 px-1 text-[12px] font-semibold">
      <span
        className={`shrink-0 whitespace-nowrap ${team === "blue" ? "text-[#4da3ff]" : "text-[#e25c69]"}`}
      >
        {team === "blue" ? `己方阵营 · ${items.length} 人` : `敌方阵营 · ${items.length} 人`}
      </span>
      <span className="truncate whitespace-nowrap text-[var(--sg-ink-2)] font-normal">
        近 30 场 · 点击玩家查看详情
      </span>
    </div>
    <div className={`grid min-h-0 flex-1 gap-2 ${items.length <= 5 ? "grid-rows-5" : "auto-rows-fr"}`}>
      {items.map((item) => (
        <PlayerScoutCard
          key={item.slot.slotId}
          item={item}
          note={playerNotes[item.slot.displayName]}
          selected={selectedSlotId === item.slot.slotId}
          onSelect={() => onSelectSlot(item)}
        />
      ))}
    </div>
  </div>
);
