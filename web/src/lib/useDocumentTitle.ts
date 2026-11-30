import { useEffect } from 'react';

/** Sets the browser tab title to "<title> · Options Desk" while the calling page is mounted. */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · Options Desk`;
  }, [title]);
}
