import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class SendWhatsAppMessageDto {
  @IsNotEmpty({ message: 'text is required' })
  @IsString()
  @MaxLength(4096)
  text!: string;

  // Our id of the message being replied to (quoted).
  @IsOptional()
  @IsUUID()
  replyToMessageId?: string;
}

// Sent as multipart form fields alongside the file.
export class SendWhatsAppMediaDto {
  // WhatsApp's caption limit.
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  caption?: string;

  @IsOptional()
  @IsUUID()
  replyToMessageId?: string;
}

export class ReactWhatsAppMessageDto {
  // A single emoji; an empty string removes our reaction.
  @IsString()
  @MaxLength(16)
  emoji!: string;
}

export class SendWhatsAppTemplateDto {
  @IsNotEmpty({ message: 'templateName is required' })
  @IsString()
  @MaxLength(512)
  templateName!: string;

  // Meta's template language code, e.g. "en_US" or "hi".
  @IsNotEmpty({ message: 'languageCode is required' })
  @IsString()
  @MaxLength(15)
  languageCode!: string;
}
