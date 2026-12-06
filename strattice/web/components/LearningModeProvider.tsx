"use client";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

const STORAGE_KEY = "strattice_learning_mode";

interface LearningModeContextValue {
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  toggle: () => void;
}

const LearningModeContext = createContext<LearningModeContextValue>({
  enabled: true,
  setEnabled: () => {},
  toggle: () => {},
});

export function LearningModeProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabledState] = useState(true);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "off") {
        setEnabledState(false);
        document.documentElement.dataset.learningMode = "off";
        return;
      }
    } catch {
      // Ignore storage access restrictions
    }
    document.documentElement.dataset.learningMode = "on";
  }, []);

  function setEnabled(next: boolean) {
    setEnabledState(next);
    const val = next ? "on" : "off";
    document.documentElement.dataset.learningMode = val;
    try {
      window.localStorage.setItem(STORAGE_KEY, val);
    } catch {
      // Ignore storage errors
    }
  }

  return (
    <LearningModeContext.Provider
      value={{
        enabled,
        setEnabled,
        toggle: () => setEnabled(!enabled),
      }}
    >
      {children}
    </LearningModeContext.Provider>
  );
}

export function useLearningMode() {
  return useContext(LearningModeContext);
}

export function LearningModeToggle({
  compact = false,
}: {
  compact?: boolean;
}) {
  const { enabled, toggle } = useLearningMode();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={toggle}
      className={[
        "inline-flex items-center gap-2 rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        compact ? "px-2.5 py-1 text-[11px]" : "px-3 py-1.5 text-xs",
        enabled
          ? "border-accent/40 bg-accent/10 text-fg hover:bg-accent/15"
          : "border-line bg-inset text-muted hover:text-fg",
      ].join(" ")}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${enabled ? "bg-accent" : "bg-faint"}`}
      />
      <span className="font-medium">
        Learning hints {enabled ? "ON" : "OFF"}
      </span>
    </button>
  );
}
