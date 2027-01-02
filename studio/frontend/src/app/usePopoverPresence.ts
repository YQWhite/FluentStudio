import { useCallback, useLayoutEffect, useRef, useState } from 'react';

// Keep the source button hidden until Motion removes the closing surface.
export function usePopoverPresence(open: boolean) {
  const [present, setPresent] = useState(open);
  const openRef = useRef(open);
  useLayoutEffect(() => { openRef.current = open; if (open) setPresent(true); }, [open]);
  const onExitComplete = useCallback(() => { if (!openRef.current) setPresent(false); }, []);
  return { present: open || present, onExitComplete };
}
