import { Transform } from 'class-transformer'
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator'

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)

export const MAX_QUESTION_LENGTH = 500
export const MAX_ANSWER_LENGTH = 2000

/** Body of `POST /api/integrations/sessions/:id/questions`: one question the passenger asked and what the robot answered. */
export class AddQuestionDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'question must not be empty' })
  @MaxLength(MAX_QUESTION_LENGTH)
  question!: string

  /** Leave it out, or send null or blank, when the robot had no answer; the reports count that question as unanswered. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_ANSWER_LENGTH)
  answer?: string | null
}
