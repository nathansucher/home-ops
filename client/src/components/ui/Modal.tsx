import {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  useEffect,
  useRef,
} from 'react';

interface UseDialogBehaviorOptions {
  onClose: () => void;
  preventClose?: boolean;
}

const openDialogStack: HTMLDivElement[] = [];

function isTopmostDialog(dialogEl: HTMLDivElement | null): boolean {
  return (
    dialogEl !== null &&
    openDialogStack.length > 0 &&
    openDialogStack[openDialogStack.length - 1] === dialogEl
  );
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'object',
  'embed',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.tabIndex < 0) return false;
    if (el.closest('[inert], [hidden]')) return false;
    if (el.getClientRects().length === 0) return false;
    if (window.getComputedStyle(el).visibility === 'hidden') return false;
    if (el instanceof HTMLInputElement && el.type === 'radio' && el.name && !el.checked) {
      const checkedInGroup = container.querySelector<HTMLInputElement>(
        `input[type="radio"][name="${CSS.escape(el.name)}"]:checked`
      );
      if (checkedInGroup) return false;
    }
    return true;
  });
}

/**
 * Shared accessible dialog behavior: nested dialog stack, Tab focus trap,
 * Escape handling (respecting defaultPrevented and preventClose),
 * backdrop click dismissal without closing on drag-out text selection, and focus restoration.
 */
export function useDialogBehavior({
  onClose,
  preventClose = false,
}: UseDialogBehaviorOptions) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const preventCloseRef = useRef(preventClose);
  const pointerDownTargetRef = useRef<EventTarget | null>(null);

  onCloseRef.current = onClose;
  preventCloseRef.current = preventClose;

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialogEl = dialogRef.current;

    if (dialogEl) {
      openDialogStack.push(dialogEl);
      if (!dialogEl.contains(document.activeElement)) {
        dialogEl.focus({ preventScroll: true });
      }
    }

    return () => {
      if (dialogEl) {
        const idx = openDialogStack.lastIndexOf(dialogEl);
        if (idx !== -1) openDialogStack.splice(idx, 1);
      }
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const dialogEl = dialogRef.current;
      if (!isTopmostDialog(dialogEl) || e.defaultPrevented) return;

      if (e.key === 'Escape') {
        if (preventCloseRef.current) return;
        e.preventDefault();
        onCloseRef.current();
        return;
      }

      if (e.key === 'Tab' && dialogEl) {
        const focusables = getFocusableElements(dialogEl);
        if (focusables.length === 0) {
          e.preventDefault();
          dialogEl.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!active || !dialogEl.contains(active) || active === dialogEl) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
          return;
        }
        if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  function handleBackdropPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    pointerDownTargetRef.current = e.target;
  }

  function handleBackdropClick(e: ReactMouseEvent<HTMLDivElement>) {
    const downTarget = pointerDownTargetRef.current;
    pointerDownTargetRef.current = null;
    if (preventCloseRef.current) return;
    if (
      e.target === e.currentTarget &&
      (downTarget === null || downTarget === e.currentTarget)
    ) {
      onCloseRef.current();
    }
  }

  return {
    dialogRef,
    handleBackdropPointerDown,
    handleBackdropClick,
  };
}

interface ModalProps {
  titleId: string;
  descriptionId?: string;
  onClose: () => void;
  preventClose?: boolean;
  maxWidthClass?: string;
  panelClassName?: string;
  backdropClassName?: string;
  children: ReactNode;
}

export function Modal({
  titleId,
  descriptionId,
  onClose,
  preventClose = false,
  maxWidthClass = 'max-w-lg',
  panelClassName = '',
  backdropClassName = 'items-center bg-black/75 p-4',
  children,
}: ModalProps) {
  const { dialogRef, handleBackdropPointerDown, handleBackdropClick } =
    useDialogBehavior({ onClose, preventClose });

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-center backdrop-blur-xs ${backdropClassName}`}
      onPointerDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className={`max-h-[90vh] w-full ${maxWidthClass} overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl outline-none dark:border-slate-800 dark:bg-slate-900 ${panelClassName}`}
      >
        {children}
      </div>
    </div>
  );
}
