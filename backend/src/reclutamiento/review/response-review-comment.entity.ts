import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
/** Comentario de un revisor sobre una respuesta (hilo con autor y fecha). */
@Entity('response_review_comments')
@Index(['responseId', 'createdAt'])
export class ResponseReviewComment {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ name: 'response_id', type: 'uuid' })
  responseId: string;
  @Column({ type: 'text' })
  body: string;
  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId: string | null;
  @Column({ name: 'author_name', type: 'varchar', length: 150, nullable: true })
  authorName: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
