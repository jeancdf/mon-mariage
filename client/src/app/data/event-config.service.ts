import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface EventConfiguration {
  weddingDate: string;
  weddingPlace: string;
  preparationStart: string;
  dailyStart: string;
  timeZone: string;
  coupleNames: string[];
}

@Injectable({ providedIn: 'root' })
export class EventConfigService {
  private readonly http = inject(HttpClient);
  private loading: Promise<EventConfiguration> | null = null;
  readonly configuration = signal<EventConfiguration | null>(null);

  load(): Promise<EventConfiguration> {
    if (this.configuration()) return Promise.resolve(this.configuration()!);
    if (!this.loading) {
      const request = firstValueFrom(this.http.get<EventConfiguration>('/api/event-config'))
        .then(config => {
          const normalized = { ...config, coupleNames: config.coupleNames ?? [] };
          if (this.loading === request) {
            this.configuration.set(normalized);
          }
          return normalized;
        })
        .finally(() => {
          if (this.loading === request) {
            this.loading = null;
          }
        });
      this.loading = request;
    }
    return this.loading;
  }

  reset(): void {
    this.configuration.set(null);
    this.loading = null;
  }

  dateLabel(): string {
    const date = this.configuration()?.weddingDate;
    return date ? new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
      .format(new Date(`${date}T12:00:00`)) : '';
  }
}
