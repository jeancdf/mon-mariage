import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

export type IdeaCategory = 'univers' | 'accueil' | 'soiree' | 'cadeaux' | 'pense';
/** Univers ideas sit in the "Notre univers" band; the others fill the board. */
export const IDEA_CATEGORIES: { value: IdeaCategory; label: string }[] = [
  { value: 'univers', label: 'Univers' },
  { value: 'accueil', label: 'Accueil & déco' },
  { value: 'soiree', label: 'Cocktail & soirée' },
  { value: 'cadeaux', label: 'Cadeaux & souvenirs' },
  { value: 'pense', label: 'Pense-bête' },
];
/** The url serves the image (a data URL in demo mode). The first photo is the card's cover. */
export interface IdeaPhoto { id: string; url: string }
/** link: an http(s) address or ''. colors: "#rrggbb" swatches. */
export interface Idea {
  id: string; category: IdeaCategory; title: string; note: string; link: string; colors: string[]; photos: IdeaPhoto[];
}
export type IdeaInput = Omit<Idea, 'id' | 'photos'>;
/** Same limits as the server. */
export const MAX_IDEA_PHOTOS = 8;
export const MAX_IDEA_COLORS = 4;

@Injectable({ providedIn: 'root' })
export class IdeasApiService {
  private readonly http = inject(HttpClient);

  load(): Promise<Idea[]> {
    return firstValueFrom(this.http.get<Idea[]>('/api/ideas'));
  }

  create(idea: IdeaInput): Promise<Idea[]> {
    return firstValueFrom(this.http.post<Idea[]>('/api/ideas', idea));
  }

  update(id: string, idea: IdeaInput): Promise<Idea[]> {
    return firstValueFrom(this.http.patch<Idea[]>(`/api/ideas/${encodeURIComponent(id)}`, idea));
  }

  remove(id: string): Promise<Idea[]> {
    return firstValueFrom(this.http.delete<Idea[]>(`/api/ideas/${encodeURIComponent(id)}`));
  }

  /** data: the image in base64, already shrunk by shrinkPhoto. */
  addPhoto(id: string, data: string): Promise<Idea[]> {
    return firstValueFrom(this.http.post<Idea[]>(`/api/ideas/${encodeURIComponent(id)}/photos`, { data }));
  }

  removePhoto(id: string, photoId: string): Promise<Idea[]> {
    return firstValueFrom(this.http.delete<Idea[]>(`/api/ideas/${encodeURIComponent(id)}/photos/${encodeURIComponent(photoId)}`));
  }
}
