"use client";

import { Check, ChevronDown, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { Environment } from "@/lib/contracts";

const allEnvironments = "All environments";

export function EnvironmentFilter({
    environments,
    loading,
    value,
    onChange,
}: {
    environments: Environment[];
    loading: boolean;
    value: string;
    onChange: (id: string) => void;
}) {
    const label = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const [open, setOpen] = useState(false);
    const [focused, setFocused] = useState("");
    const projects = new Map<string, Environment[]>();
    for (const environment of environments) {
        const project = projects.get(environment.project_id);
        if (project) project.push(environment);
        else projects.set(environment.project_id, [environment]);
    }
    const multipleOrganizations =
        new Set(environments.map(({ organization_id }) => organization_id))
            .size > 1;
    const selected = environments.find(({ id }) => id === value);
    const selectedId = selected?.id ?? "";

    useEffect(() => {
        if (!open) return;
        const picker = dialog.current;
        const button = trigger.current;
        if (!picker || !button) return;

        const positionPicker = () => {
            const anchor = button.getBoundingClientRect();
            const width = Math.min(
                Math.max(anchor.width, 260),
                window.innerWidth - 24,
            );
            const below = window.innerHeight - anchor.bottom - 20;
            const above = anchor.top - 20;
            const placeAbove = below < 240 && above > below;
            picker.style.setProperty("--picker-width", `${width}px`);
            picker.style.setProperty(
                "--picker-left",
                `${Math.max(12, Math.min(anchor.left, window.innerWidth - width - 12))}px`,
            );
            picker.style.setProperty(
                "--picker-top",
                placeAbove ? "auto" : `${anchor.bottom + 6}px`,
            );
            picker.style.setProperty(
                "--picker-bottom",
                placeAbove
                    ? `${window.innerHeight - anchor.top + 6}px`
                    : "auto",
            );
            picker.style.setProperty(
                "--picker-space",
                `${placeAbove ? above : below}px`,
            );
        };

        positionPicker();
        picker.showModal();
        picker
            .querySelector<HTMLButtonElement>('[aria-selected="true"]')
            ?.focus();
        window.addEventListener("resize", positionPicker);
        return () => {
            window.removeEventListener("resize", positionPicker);
            picker.close();
        };
    }, [open]);

    function navigate(event: KeyboardEvent<HTMLDivElement>) {
        const options = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>(
                '[role="option"]',
            ),
        );
        const current = options.findIndex((option) => option === event.target);
        if (current < 0) return;
        const last = options.length - 1;
        let next: number;
        switch (event.key) {
            case "ArrowDown":
                next = Math.min(current + 1, last);
                break;
            case "ArrowUp":
                next = Math.max(current - 1, 0);
                break;
            case "Home":
                next = 0;
                break;
            case "End":
                next = last;
                break;
            default:
                return;
        }
        event.preventDefault();
        options[next]?.focus();
    }

    function option(id: string, name: string) {
        return (
            <button
                key={id}
                type="button"
                className="environment-picker-option"
                role="option"
                aria-selected={id === selectedId}
                tabIndex={id === focused ? 0 : -1}
                onFocus={() => setFocused(id)}
                onClick={() => {
                    dialog.current?.close();
                    if (id !== value) onChange(id);
                }}
            >
                <span>{name}</span>
                {id === selectedId && <Check size={16} aria-hidden="true" />}
            </button>
        );
    }

    return (
        <>
            <span id={label} className="environment-filter-label">
                Filter by environment
            </span>
            <button
                ref={trigger}
                type="button"
                className="environment-filter-trigger"
                aria-labelledby={`${label} ${label}-value`}
                aria-controls={`${label}-picker`}
                aria-haspopup="dialog"
                aria-expanded={open}
                disabled={environments.length === 0}
                onClick={() => {
                    setFocused(selectedId);
                    setOpen(true);
                }}
            >
                <span
                    className="environment-filter-value"
                    id={`${label}-value`}
                >
                    <span>
                        {selected?.name ??
                            (loading && environments.length === 0
                                ? "Loading environments…"
                                : allEnvironments)}
                    </span>
                    {selected && (
                        <small>
                            {selected.project_name}
                            {multipleOrganizations &&
                                ` · ${selected.organization_name}`}
                        </small>
                    )}
                </span>
                <ChevronDown size={16} aria-hidden="true" />
            </button>
            <dialog
                ref={dialog}
                id={`${label}-picker`}
                className="dialog environment-picker"
                aria-labelledby={`${label}-title`}
                onClick={(event) => {
                    if (event.target === event.currentTarget)
                        event.currentTarget.close();
                }}
                onClose={() => {
                    if (dialog.current?.open) return;
                    setOpen(false);
                    trigger.current?.focus();
                }}
            >
                <div className="dialog-header">
                    <h2 id={`${label}-title`}>Filter by environment</h2>
                    <button
                        type="button"
                        className="icon-button"
                        aria-label="Close environment filter"
                        onClick={() => dialog.current?.close()}
                    >
                        <X size={18} aria-hidden="true" />
                    </button>
                </div>
                <div
                    className="environment-picker-list"
                    role="listbox"
                    aria-labelledby={`${label}-title`}
                    onKeyDown={navigate}
                >
                    {option("", allEnvironments)}
                    {Array.from(projects, ([id, items]) => {
                        const project = items[0];
                        const groupLabel = `${label}-project-${id}`;
                        return (
                            <div
                                className="environment-picker-group"
                                key={id}
                                role="group"
                                aria-labelledby={groupLabel}
                            >
                                <p id={groupLabel}>
                                    {project.project_name}
                                    {multipleOrganizations && (
                                        <small>
                                            {project.organization_name}
                                        </small>
                                    )}
                                </p>
                                {items.map(({ id, name }) => option(id, name))}
                            </div>
                        );
                    })}
                </div>
            </dialog>
        </>
    );
}
