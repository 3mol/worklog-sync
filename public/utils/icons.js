import { html } from 'htm/preact';

const Svg = ({ size = 14, viewBox = '0 0 16 16', children }) => html`
  <svg
    width=${size}
    height=${size}
    viewBox=${viewBox}
    fill="none"
    stroke="currentColor"
    stroke-width="1.65"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    style="flex-shrink:0; display:inline-block;"
  >
    ${children}
  </svg>
`;

export const IconLogo = () => html`
  <${Svg} size=${16} viewBox="0 0 16 16">
    <rect x="2" y="3" width="6" height="2.5" rx="1" />
    <rect x="6" y="7" width="8" height="2.5" rx="1" />
    <rect x="3" y="11" width="7" height="2.5" rx="1" />
  <//>
`;

export const IconGantt = () => html`
  <${Svg}>
    <path d="M2.5 4h6M5 8h8.5M3.5 12h6.5" />
  <//>
`;

export const IconStream = () => html`
  <${Svg}>
    <path d="M2.5 4h11M2.5 8h11M2.5 12h7" />
  <//>
`;

export const IconReport = () => html`
  <${Svg}>
    <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
    <path d="M5 5.5h6M5 8h6M5 10.5h3.5" />
  <//>
`;

export const IconSettings = () => html`
  <${Svg}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    <circle cx="5.5" cy="4.5" r="1.25" fill="currentColor" />
    <circle cx="10.5" cy="8" r="1.25" fill="currentColor" />
    <circle cx="6.5" cy="11.5" r="1.25" fill="currentColor" />
  <//>
`;

export const IconSearch = () => html`
  <${Svg}>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5L13.5 13.5" />
  <//>
`;

export const IconScan = () => html`
  <${Svg}>
    <path d="M2.5 5V3.5a1 1 0 0 1 1-1H5M11 2.5h1.5a1 1 0 0 1 1 1V5M13.5 11v1.5a1 1 0 0 1-1 1H11M5 13.5H3.5a1 1 0 0 1-1-1V11" />
    <path d="M4.5 8h7" />
  <//>
`;

export const IconAnalyze = () => html`
  <${Svg}>
    <path d="M8 2v2.2M8 11.8V14M2 8h2.2M11.8 8H14M3.8 3.8l1.5 1.5M10.7 10.7l1.5 1.5M12.2 3.8l-1.5 1.5M5.3 10.7l-1.5 1.5" />
  <//>
`;

export const IconChevronDown = () => html`
  <${Svg} size=${12}>
    <path d="M4 6l4 4 4-4" />
  <//>
`;

export const IconCheck = () => html`
  <${Svg} size=${13}>
    <path d="M3 8.5l3.2 3.2L13 4.8" />
  <//>
`;

export const IconClose = () => html`
  <${Svg}>
    <path d="M4 4l8 8M12 4l-8 8" />
  <//>
`;

export const IconCopy = () => html`
  <${Svg}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
    <path d="M10.5 5.5V3.7a1.2 1.2 0 0 0-1.2-1.2H3.7a1.2 1.2 0 0 0-1.2 1.2v5.6a1.2 1.2 0 0 0 1.2 1.2h1.8" />
  <//>
`;

export const IconSend = () => html`
  <${Svg}>
    <path d="M13.5 2.5L7.2 8.8M13.5 2.5l-4 11-2.3-4.7-4.7-2.3 11-4z" />
  <//>
`;

export const IconUpload = () => html`
  <${Svg}>
    <path d="M8 10.5V3M5 5.8L8 2.8l3 3M3 11v1.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V11" />
  <//>
`;

export const IconBan = () => html`
  <${Svg}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M4.2 4.2l7.6 7.6" />
  <//>
`;

export const IconRefresh = () => html`
  <${Svg}>
    <path d="M13 4.5A5.5 5.5 0 0 0 3.7 5.5M3 11.5A5.5 5.5 0 0 0 12.3 10.5" />
    <path d="M13 2.5v2.5h-2.5M3 13.5V11h2.5" />
  <//>
`;

export const IconPalette = () => html`
  <${Svg}>
    <circle cx="5" cy="5.5" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="11" cy="5.5" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="5" cy="10.5" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="11" cy="10.5" r="1.2" fill="currentColor" stroke="none" />
  <//>
`;

export const IconTrash = () => html`
  <${Svg}>
    <path d="M3 4.5h10M6.2 4.5V3h3.6v1.5M5 4.5l.6 8.5h4.8l.6-8.5" />
  <//>
`;

export const IconPlus = () => html`
  <${Svg}>
    <path d="M8 3v10M3 8h10" />
  <//>
`;

export const IconRotate = () => html`
  <${Svg}>
    <path d="M3 7.5a5 5 0 1 1 1.5 3.6M3 4.5v3h3" />
  <//>
`;

export const IconSun = () => html`
  <${Svg}>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M12.4 3.6l-1.05 1.05M4.65 11.35L3.6 12.4" />
  <//>
`;

export const IconMoon = () => html`
  <${Svg}>
    <path d="M13 9.75A5.25 5.25 0 0 1 6.25 3a5.25 5.25 0 1 0 6.75 6.75z" />
  <//>
`;

export const IconExternalLink = () => html`
  <${Svg}>
    <path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
  <//>
`;

export const IconPieChart = () => html`
  <${Svg}>
    <path d="M8.5 2.5a5.5 5.5 0 1 0 5 5H8.5V2.5z" />
    <path d="M10.5 2.7A5.5 5.5 0 0 1 13.3 5.5h-2.8V2.7z" />
  <//>
`;

export const IconCalendar = () => html`
  <${Svg}>
    <rect x="2.2" y="3.2" width="11.6" height="10.6" rx="1.5" />
    <path d="M5.2 1.8v2.6M10.8 1.8v2.6M2.2 6.5h11.6" />
  <//>
`;

export const IconReview = () => html`
  <${Svg}>
    <path d="M3 3.5h10a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6.5L3 14.5V4.5a1 1 0 0 1 1-1z" />
    <path d="M5.5 7h5M5.5 9.5h3.5" />
  <//>
`;

export const IconSparkles = () => html`
  <${Svg}>
    <path d="M8 2l1.2 3.3L12.5 6.5 9.2 7.7 8 11 6.8 7.7 3.5 6.5 6.8 5.3 8 2z" />
    <path d="M12.5 10.5l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6.6-1.5z" />
  <//>
`;

export const IconDownload = () => html`
  <${Svg}>
    <path d="M8 2.8v7.5M5 7.5l3 3 3-3M3 12v1.2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V12" />
  <//>
`;

export const IconEdit = () => html`
  <${Svg}>
    <path d="M10.8 2.8l2.4 2.4-7.2 7.2-2.9.5.5-2.9 7.2-7.2z" />
  <//>
`;

export const IconTree = () => html`
  <${Svg}>
    <path d="M8 14V7.5M8 10.5l-2.8-2M8 9l2.8-1.8" />
    <circle cx="8" cy="4.2" r="2.2" />
    <circle cx="4.2" cy="7.2" r="1.6" />
    <circle cx="11.8" cy="6.6" r="1.6" />
  <//>
`;
