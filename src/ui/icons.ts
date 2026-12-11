/** Interface glyphs, 24×24 line icons. */
const line = (d: string, extra = "") =>
	`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${extra}>${d}</svg>`

export const UNDO = line('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>')
export const REDO = line('<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>')
export const HELP = line(
	'<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14"/><circle cx="12" cy="17.2" r=".6" fill="currentColor"/>',
)
export const TUNE = line(
	'<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
)
export const SHARE = line(
	'<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7"/><path d="M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/>',
)
export const FIND = line('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>')
export const FIT = line(
	'<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/><circle cx="12" cy="12" r="2.5"/>',
)
export const TRASH = line('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>')
export const BRANCH = line('<circle cx="6" cy="12" r="3"/><path d="M9 12h6m2-4v8m-4-4h8"/>')
export const SPOTLIGHT = line('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>')
export const LABEL = line('<path d="M3 4h8l10 10-7 7L3 10z"/><circle cx="7.5" cy="7.5" r="1"/>')
export const NOTES = line('<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/>', ' class="sq"')
export const CLOSE = line('<path d="M6 6l12 12M18 6 6 18"/>', ' class="sq"')
export const SMILE = line(
	'<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><circle cx="9" cy="10" r=".6" fill="currentColor"/><circle cx="15" cy="10" r=".6" fill="currentColor"/>',
)

/** Link type glyphs, 28×12: group, depends, loose, opposes. */
const wide = (d: string) =>
	`<svg viewBox="0 0 28 12" fill="none" stroke="currentColor" stroke-linecap="round">${d}</svg>`
export const LINK_GLYPHS = [
	wide('<path d="M3 6h22" stroke-width="3"/>'),
	wide(
		'<path d="M3 6h17" stroke-width="1.6"/><path d="M19 2.5 25 6l-6 3.5z" fill="currentColor" stroke="none"/>',
	),
	wide('<path d="M3 6h22" stroke-width="2.2" stroke-dasharray="0.01 5"/>'),
	wide('<path d="M3 4h22M3 8h22" stroke-width="1.3"/>'),
]
export const FLIP = wide('<path d="M5 4h18l-3-2.5M23 8H5l3 2.5" stroke-width="1.6" stroke-linejoin="round"/>')
