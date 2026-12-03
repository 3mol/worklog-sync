export interface RawActivity {
  source: string;
  sessionId: string;
  project: string;
  touchedProjects?: string[];
  timestamp: number;
  userPrompt: string;
}

export interface ActivityBlock {
  source: string;
  project: string;
  touchedProjects: string[];
  date: string; // YYYY-MM-DD (local time)
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  startTs: number;
  endTs: number;
  prompts: string[];
}

export interface ScanResult {
  activities: RawActivity[];
  blocks: ActivityBlock[];
  latestTimestamp: number | null;
}

export interface AgentScanner {
  readonly name: string;
  scan(sinceTimestamp: number): Promise<ScanResult>;
}
