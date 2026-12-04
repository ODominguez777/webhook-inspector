"use client";

import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

export function Dialog({
    title,
    children,
    onClose,
    wide = false,
    closeDisabled = false,
}: {
    title: string;
    children: ReactNode;
    onClose: () => void;
    wide?: boolean;
    closeDisabled?: boolean;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const label = useId();
    useEffect(() => {
        const dialog = ref.current;
        if (!dialog) return;
        dialog.showModal();
        return () => dialog.close();
    }, []);

    return (
        <dialog
            ref={ref}
            className={`dialog${wide ? " dialog-wide" : ""}`}
            aria-labelledby={label}
            onCancel={(event) => {
                event.preventDefault();
                if (!closeDisabled) onClose();
            }}
        >
            <div className="dialog-header">
                <h2 id={label}>{title}</h2>
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Close dialog"
                    onClick={onClose}
                    disabled={closeDisabled}
                >
                    <X size={20} aria-hidden="true" />
                </button>
            </div>
            {children}
        </dialog>
    );
}
