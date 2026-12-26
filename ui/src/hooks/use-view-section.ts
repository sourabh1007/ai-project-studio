import { useEffect, useRef } from 'react';

/**
 * Deep links into a section of a top-level view (a Settings tab, the Task
 * Tracker's Meetings tab). A request made before the view mounts is kept until
 * the view takes it; a mounted view receives it immediately.
 */
const OPEN_VIEW_SECTION_EVENT = 'studio:open-view-section';
const pending = new Map<string, string>();

export function requestViewSection(view: string, section: string): void {
  pending.set(view, section);
  window.dispatchEvent(new CustomEvent(OPEN_VIEW_SECTION_EVENT, { detail: view }));
}

/** Calls `apply` with each section requested for `view` (including one requested before mount). */
export function useViewSection(view: string, apply: (section: string) => void): void {
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    const take = () => {
      const section = pending.get(view);
      if (section === undefined) return;
      pending.delete(view);
      applyRef.current(section);
    };
    take();
    const onRequest = (event: Event) => {
      if ((event as CustomEvent<unknown>).detail === view) take();
    };
    window.addEventListener(OPEN_VIEW_SECTION_EVENT, onRequest);
    return () => window.removeEventListener(OPEN_VIEW_SECTION_EVENT, onRequest);
  }, [view]);
}
