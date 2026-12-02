import {
  Activity, Box, CalendarClock, CircleHelp, Container, HardDrive, History,
  Layers, ListOrdered, RefreshCw, Rocket, Server, Settings, SlidersHorizontal, Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { WorkspacePage } from '../../workspace-model';

export const workspaceIcons: Record<WorkspacePage, LucideIcon> = {
  deploy: Box,
  task: Activity,
  schedules: CalendarClock,
  'release-manifest': ListOrdered,
  history: History,
  services: Layers,
  targets: SlidersHorizontal,
  servers: Server,
  tools: Wrench,
  images: Container,
  settings: Settings,
};

export const settingsIcons: Readonly<Record<string, LucideIcon | undefined>> = {
  general: Settings,
  deploy: Rocket,
  data: HardDrive,
  update: RefreshCw,
  help: CircleHelp,
};
