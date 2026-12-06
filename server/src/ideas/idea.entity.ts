import { Column, CreateDateColumn, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

export const IDEA_CATEGORIES = ['univers', 'accueil', 'soiree', 'cadeaux', 'pense'] as const;
export type IdeaCategory = typeof IDEA_CATEGORIES[number];

/** One idea of the inspiration board: a title, a note, an optional link and colors, and photos. */
@Entity({ name: 'ideas' })
export class IdeaEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  category!: IdeaCategory;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text', default: '' })
  note!: string;

  /** An http(s) link to the inspiration (Pinterest, Instagram…), or ''. */
  @Column({ type: 'text', default: '' })
  link!: string;

  /** Swatches as "#rrggbb", shown for the Univers ideas. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  colors!: string[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/** Single row written when the starting ideas are created, so deleting every idea never brings them back. */
@Entity({ name: 'idea_board' })
export class IdeaBoardEntity {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @CreateDateColumn({ type: 'timestamptz' })
  seededAt!: Date;
}
