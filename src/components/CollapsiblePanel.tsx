import React from "react";
import { ChevronDown, ChevronUp, type LucideIcon } from "lucide-react";

interface CollapsiblePanelProps {
  title: string;
  icon: LucideIcon;
  isOpen: boolean;
  onToggle: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}

export function CollapsiblePanel({
  title,
  icon: PanelIcon,
  isOpen,
  onToggle,
  disabled,
  children,
}: CollapsiblePanelProps) {
  return (
    <section className="rounded-lg bg-white shadow-sm">
      <button
        type="button"
        disabled={disabled}
        aria-expanded={isOpen}
        onClick={(e) => {
          e.preventDefault();
          onToggle();
        }}
        className="flex w-full items-center gap-3 px-4 py-4 text-left sm:px-6"
      >
        <PanelIcon className="h-5 w-5 shrink-0 text-blue-600" />
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-gray-900 sm:text-lg">
          {title}
        </h2>
        {!disabled &&
          (isOpen ? (
            <ChevronUp className="h-5 w-5 shrink-0 text-gray-400" />
          ) : (
            <ChevronDown className="h-5 w-5 shrink-0 text-gray-400" />
          ))}
      </button>

      {isOpen && <div className="px-4 pb-5 sm:px-6 sm:pb-6">{children}</div>}
    </section>
  );
}
