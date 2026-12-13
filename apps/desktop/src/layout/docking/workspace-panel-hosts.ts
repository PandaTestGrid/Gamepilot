import { createContext } from 'react';
/** Permanent React portal targets move between disposable dock slots and hidden parking. */
export class WorkspacePanelHosts {
  parking: HTMLDivElement | null = null;
  setParking(element: HTMLDivElement | null): void { this.parking = element; }
  hosts = new Map<string, HTMLDivElement>();
  slots = new Map<string, HTMLDivElement>();
  headerHosts = new Map<string, HTMLDivElement>();
  headerSlots = new Map<string, HTMLDivElement>();
  placeHeader(id: string): void {
    const host = this.headerHosts.get(id), slot = this.headerSlots.get(id);
    if (!host) return;
    host.toggleAttribute('hidden', !slot); host.toggleAttribute('inert', !slot);
    const destination = slot ?? this.parking;
    if (destination && host.parentElement !== destination) destination.appendChild(host);
  }
  place(id: string): void {
    const host = this.hosts.get(id), slot = this.slots.get(id);
    if (!host) return;
    host.toggleAttribute('hidden', !slot); host.toggleAttribute('inert', !slot);
    const destination = slot ?? this.parking;
    if (destination && host.parentElement !== destination) destination.appendChild(host);
  }
  parkAll(): void {
    this.slots.clear();
    for (const id of this.hosts.keys()) this.place(id);
  }
}
export const WorkspaceHostsContext = createContext<WorkspacePanelHosts | null>(null);
