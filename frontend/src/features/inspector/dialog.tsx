"use client";

import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

export function Dialog({
    title,
    children,
    onClose,
    wide = false,
}: {
    title: string;
    children: ReactNode;
    onClose: () => void;
    wide?: boolean;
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
                onClose();
            }}
        >
            <div className="dialog-header">
                <h2 id={label}>{title}</h2>
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Close dialog"
                    onClick={onClose}
                >
                    <X size={20} aria-hidden="true" />
                </button>
            </div>
            {children}
        </dialog>
    );
}
