// ThemeModeContext tests: light is the default, the choice persists, and the
// toggle flips both the React mode and the <html data-theme> attribute that
// drives the CSS variables. No em dashes (CLAUDE.md).
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { ThemeModeProvider, useThemeMode, THEME_STORAGE_KEY } from "@/context/ThemeModeContext";

function Probe() {
  const { mode, toggleMode } = useThemeMode();
  return (
    <button data-testid="probe" onClick={toggleMode}>
      {mode}
    </button>
  );
}

function renderProvider() {
  return render(
    <ThemeModeProvider>
      <Probe />
    </ThemeModeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("ThemeModeContext", () => {
  it("defaults to light and stamps the html data-theme + localStorage", () => {
    renderProvider();
    expect(screen.getByTestId("probe")).toHaveTextContent("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("toggles light -> dark and updates the attribute + storage", () => {
    renderProvider();
    fireEvent.click(screen.getByTestId("probe"));
    expect(screen.getByTestId("probe")).toHaveTextContent("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("initializes from a persisted dark choice", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
    renderProvider();
    expect(screen.getByTestId("probe")).toHaveTextContent("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("ignores an invalid stored value and falls back to light", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "neon");
    renderProvider();
    expect(screen.getByTestId("probe")).toHaveTextContent("light");
  });
});
