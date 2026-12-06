import { BadRequestException, ConflictException, Injectable, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { imageType, MAX_PHOTO_BYTES } from '../civil/civil.service';
import { IDEA_CATEGORIES, IdeaBoardEntity, IdeaCategory, IdeaEntity } from './idea.entity';
import { IdeaPhotoEntity } from './idea-photo.entity';
import { IDEAS_SEED } from './ideas-seed';

export interface IdeaPhoto { id: string; url: string }
export interface Idea {
  id: string; category: IdeaCategory; title: string; note: string; link: string; colors: string[]; photos: IdeaPhoto[];
}
type IdeaInput = { category?: unknown; title?: unknown; note?: unknown; link?: unknown; colors?: unknown };

export const MAX_PHOTOS_PER_IDEA = 8;
export const MAX_COLORS_PER_IDEA = 4;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLOR = /^#[0-9a-f]{6}$/i;

const text = (value: unknown, max: number, label: string): string => {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result.length > max) throw new BadRequestException(`${label} : ${max} caractères au maximum.`);
  return result;
};

/** Only http(s) links: the page renders them as hrefs. */
const link = (value: unknown): string => {
  const result = text(value, 500, 'Lien');
  if (!result) return '';
  try {
    const url = new URL(result);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch { /* falls through */ }
  throw new BadRequestException('Lien invalide : il doit commencer par http:// ou https://.');
};

const colors = (value: unknown): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_COLORS_PER_IDEA || !value.every(color => typeof color === 'string' && COLOR.test(color))) {
    throw new BadRequestException(`Couleurs invalides : ${MAX_COLORS_PER_IDEA} au maximum, au format #rrggbb.`);
  }
  return value.map(color => color.toLowerCase());
};

/** Every field is required on create; on update, only the fields present change. */
const values = (input: IdeaInput, current?: IdeaEntity) => {
  const body = input && typeof input === 'object' ? input : {};
  const category = body.category ?? current?.category;
  if (!IDEA_CATEGORIES.includes(category as IdeaCategory)) throw new BadRequestException('Thème invalide.');
  const title = body.title === undefined && current ? current.title : text(body.title, 200, 'Titre');
  if (!title) throw new BadRequestException('Le titre est obligatoire.');
  return {
    category: category as IdeaCategory,
    title,
    note: body.note === undefined && current ? current.note : text(body.note, 2000, 'Note'),
    link: body.link === undefined && current ? current.link : link(body.link),
    colors: body.colors === undefined && current ? current.colors : colors(body.colors),
  };
};

@Injectable()
export class IdeasService implements OnApplicationBootstrap {
  constructor(
    @InjectRepository(IdeaEntity)
    private readonly ideaRepository: Repository<IdeaEntity>,
  ) {}

  private transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.ideaRepository.manager.transaction(work);
  }

  /** Creates the spreadsheet's ideas once; the board row remembers it. */
  async onApplicationBootstrap(): Promise<void> {
    await this.transaction(async manager => {
      const boards = manager.getRepository(IdeaBoardEntity);
      if (await boards.count()) return;
      await boards.save(boards.create({ id: 1 }));
      const ideas = manager.getRepository(IdeaEntity);
      if (await ideas.count()) return;
      // One at a time so createdAt keeps the spreadsheet's order.
      for (const seed of IDEAS_SEED) await ideas.save(ideas.create({ link: '', colors: [], ...seed }));
    });
  }

  list(): Promise<Idea[]> {
    return this.transaction(manager => this.read(manager));
  }

  private async read(manager: EntityManager): Promise<Idea[]> {
    const ideas = await manager.getRepository(IdeaEntity).find({ order: { createdAt: 'ASC', id: 'ASC' } });
    const photos = await manager.getRepository(IdeaPhotoEntity)
      .find({ select: { id: true, ideaId: true }, order: { createdAt: 'ASC', id: 'ASC' } });
    return ideas.map(idea => ({
      id: idea.id, category: idea.category, title: idea.title, note: idea.note, link: idea.link, colors: idea.colors ?? [],
      photos: photos.filter(photo => photo.ideaId === idea.id).map(photo => ({ id: photo.id, url: `/api/ideas/photos/${photo.id}` })),
    }));
  }

  private async find(manager: EntityManager, id: string): Promise<IdeaEntity> {
    const idea = UUID.test(id) ? await manager.getRepository(IdeaEntity).findOne({ where: { id } }) : null;
    if (!idea) throw new NotFoundException('Idée introuvable.');
    return idea;
  }

  async create(input: IdeaInput): Promise<Idea[]> {
    const idea = values(input);
    return this.transaction(async manager => {
      const ideas = manager.getRepository(IdeaEntity);
      await ideas.save(ideas.create(idea));
      return this.read(manager);
    });
  }

  update(id: string, input: IdeaInput): Promise<Idea[]> {
    return this.transaction(async manager => {
      const idea = await this.find(manager, id);
      await manager.getRepository(IdeaEntity).update({ id }, values(input, idea));
      return this.read(manager);
    });
  }

  remove(id: string): Promise<Idea[]> {
    return this.transaction(async manager => {
      await this.find(manager, id);
      await manager.getRepository(IdeaPhotoEntity).delete({ ideaId: id });
      await manager.getRepository(IdeaEntity).delete({ id });
      return this.read(manager);
    });
  }

  /** Adds a JPEG, PNG or WebP photo sent as base64 (the client shrinks it first). */
  async addPhoto(id: string, input: { data?: unknown }): Promise<Idea[]> {
    const encoded = input?.data;
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new BadRequestException('Photo invalide.');
    const data = Buffer.from(encoded, 'base64');
    if (data.length > MAX_PHOTO_BYTES) throw new BadRequestException('Photo trop lourde : 700 Ko au maximum.');
    const contentType = imageType(data);
    if (!contentType) throw new BadRequestException('Format non pris en charge : JPEG, PNG ou WebP.');
    return this.transaction(async manager => {
      await this.find(manager, id);
      const photos = manager.getRepository(IdeaPhotoEntity);
      if (await photos.count({ where: { ideaId: id } }) >= MAX_PHOTOS_PER_IDEA) {
        throw new ConflictException(`${MAX_PHOTOS_PER_IDEA} photos au maximum par idée.`);
      }
      await photos.save(photos.create({ ideaId: id, contentType, data }));
      return this.read(manager);
    });
  }

  removePhoto(id: string, photoId: string): Promise<Idea[]> {
    return this.transaction(async manager => {
      const result = UUID.test(id) && UUID.test(photoId)
        ? await manager.getRepository(IdeaPhotoEntity).delete({ id: photoId, ideaId: id })
        : { affected: 0 };
      if (!result.affected) throw new NotFoundException('Photo introuvable.');
      return this.read(manager);
    });
  }

  async photo(photoId: string): Promise<{ contentType: string; data: Buffer }> {
    const photo = UUID.test(photoId)
      ? await this.ideaRepository.manager.getRepository(IdeaPhotoEntity)
        .findOne({ select: { contentType: true, data: true }, where: { id: photoId } })
      : null;
    if (!photo) throw new NotFoundException('Photo introuvable.');
    return { contentType: photo.contentType, data: photo.data };
  }
}
