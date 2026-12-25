export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      arrangements: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          firstSeenAt?: string;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      auto_silence_dismissals: {
        Row: {
          authorKey: string;
          dismissedAt: string;
          dismissedBy: string | null;
        };
        ComputedFields: never;
        Insert: {
          authorKey: string;
          dismissedAt?: string;
          dismissedBy?: string | null;
        };
        Update: {
          authorKey?: string;
          dismissedAt?: string;
          dismissedBy?: string | null;
        };
        Relationships: [];
      };
      blocked_addresses: {
        Row: {
          address: string;
          createdAt: string;
          id: string;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          address: string;
          createdAt?: string;
          id?: string;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          address?: string;
          createdAt?: string;
          id?: string;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'blocked_addresses_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      blocked_authors: {
        Row: {
          authorKey: string;
          createdAt: string;
          id: string;
          name: string | null;
          profileUrl: string | null;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          authorKey: string;
          createdAt?: string;
          id?: string;
          name?: string | null;
          profileUrl?: string | null;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          authorKey?: string;
          createdAt?: string;
          id?: string;
          name?: string | null;
          profileUrl?: string | null;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'blocked_authors_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      cities: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          countryCode: string;
          firstSeenAt: string;
          geonamesId: number | null;
          id: string;
          name: string;
          nameKey: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          countryCode: string;
          firstSeenAt: string;
          geonamesId?: number | null;
          id: string;
          name: string;
          nameKey: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          countryCode?: string;
          firstSeenAt?: string;
          geonamesId?: number | null;
          id?: string;
          name?: string;
          nameKey?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'cities_countryCode_fkey';
            columns: ['countryCode'];
            isOneToOne: false;
            referencedRelation: 'countries';
            referencedColumns: ['code'];
          },
        ];
      };
      collection_batches: {
        Row: {
          actor: string;
          apifyRunId: string | null;
          attempts: number;
          channel: string;
          createdAt: string;
          formatVersion: number;
          id: string;
          ingestedAt: string | null;
          itemCount: number;
          lastError: string | null;
          observedAt: string;
          report: Json | null;
          segmentRunId: string;
          status: string;
          storageKey: string;
        };
        ComputedFields: never;
        Insert: {
          actor: string;
          apifyRunId?: string | null;
          attempts?: number;
          channel: string;
          createdAt?: string;
          formatVersion: number;
          id: string;
          ingestedAt?: string | null;
          itemCount: number;
          lastError?: string | null;
          observedAt: string;
          report?: Json | null;
          segmentRunId: string;
          status: string;
          storageKey: string;
        };
        Update: {
          actor?: string;
          apifyRunId?: string | null;
          attempts?: number;
          channel?: string;
          createdAt?: string;
          formatVersion?: number;
          id?: string;
          ingestedAt?: string | null;
          itemCount?: number;
          lastError?: string | null;
          observedAt?: string;
          report?: Json | null;
          segmentRunId?: string;
          status?: string;
          storageKey?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'collection_batches_segmentRunId_fkey';
            columns: ['segmentRunId'];
            isOneToOne: true;
            referencedRelation: 'search_segment_runs';
            referencedColumns: ['id'];
          },
        ];
      };
      collection_ticks: {
        Row: {
          channel: string;
          doneQueryIds: string[];
          finishedAt: string;
          id: string;
          plannedQueryIds: string[];
          tickAt: string;
        };
        ComputedFields: never;
        Insert: {
          channel: string;
          doneQueryIds: string[];
          finishedAt: string;
          id: string;
          plannedQueryIds: string[];
          tickAt: string;
        };
        Update: {
          channel?: string;
          doneQueryIds?: string[];
          finishedAt?: string;
          id?: string;
          plannedQueryIds?: string[];
          tickAt?: string;
        };
        Relationships: [];
      };
      companies: {
        Row: {
          createdAt: string;
          description: string | null;
          employeeCount: number | null;
          employeeCountMax: number | null;
          employeeCountMin: number | null;
          firstSeenAt: string;
          headquartersCountryCode: string | null;
          id: string;
          industries: string[];
          lastSeenAt: string;
          linkedinId: string;
          linkedinUrl: string | null;
          name: string | null;
          specialities: string[];
          universalName: string | null;
          updatedAt: string;
          website: string | null;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          description?: string | null;
          employeeCount?: number | null;
          employeeCountMax?: number | null;
          employeeCountMin?: number | null;
          firstSeenAt: string;
          headquartersCountryCode?: string | null;
          id: string;
          industries: string[];
          lastSeenAt: string;
          linkedinId: string;
          linkedinUrl?: string | null;
          name?: string | null;
          specialities: string[];
          universalName?: string | null;
          updatedAt?: string;
          website?: string | null;
        };
        Update: {
          createdAt?: string;
          description?: string | null;
          employeeCount?: number | null;
          employeeCountMax?: number | null;
          employeeCountMin?: number | null;
          firstSeenAt?: string;
          headquartersCountryCode?: string | null;
          id?: string;
          industries?: string[];
          lastSeenAt?: string;
          linkedinId?: string;
          linkedinUrl?: string | null;
          name?: string | null;
          specialities?: string[];
          universalName?: string | null;
          updatedAt?: string;
          website?: string | null;
        };
        Relationships: [];
      };
      contacts: {
        Row: {
          createdAt: string;
          id: string;
          isPrimary: boolean;
          kind: string;
          label: string | null;
          updatedAt: string;
          userId: string;
          value: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          id: string;
          isPrimary?: boolean;
          kind: string;
          label?: string | null;
          updatedAt?: string;
          userId: string;
          value: string;
        };
        Update: {
          createdAt?: string;
          id?: string;
          isPrimary?: boolean;
          kind?: string;
          label?: string | null;
          updatedAt?: string;
          userId?: string;
          value?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'contacts_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      contract_types: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          firstSeenAt?: string;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      countries: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          firstSeenAt?: string;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      email_questions: {
        Row: {
          createdAt: string;
          emailSendId: string;
          id: string;
          postJobId: string;
          quote: string;
          required: string;
          userId: string;
          why: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          emailSendId: string;
          id?: string;
          postJobId: string;
          quote: string;
          required: string;
          userId: string;
          why: string;
        };
        Update: {
          createdAt?: string;
          emailSendId?: string;
          id?: string;
          postJobId?: string;
          quote?: string;
          required?: string;
          userId?: string;
          why?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'email_questions_emailSendId_fkey';
            columns: ['emailSendId'];
            isOneToOne: false;
            referencedRelation: 'email_sends';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'email_questions_postJobId_fkey';
            columns: ['postJobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'email_questions_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      email_runtime: {
        Row: {
          createdAt: string;
          firstOnAt: string | null;
          gateModel: string | null;
          gatePromptHash: string | null;
          gateSchemaVersion: number | null;
          id: number;
          sendingOn: boolean;
          updatedAt: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          firstOnAt?: string | null;
          gateModel?: string | null;
          gatePromptHash?: string | null;
          gateSchemaVersion?: number | null;
          id: number;
          sendingOn?: boolean;
          updatedAt?: string;
        };
        Update: {
          createdAt?: string;
          firstOnAt?: string | null;
          gateModel?: string | null;
          gatePromptHash?: string | null;
          gateSchemaVersion?: number | null;
          id?: number;
          sendingOn?: boolean;
          updatedAt?: string;
        };
        Relationships: [];
      };
      email_sends: {
        Row: {
          attachmentFilename: string | null;
          attempts: number;
          body: string | null;
          claimedAt: string | null;
          confirmed: string[];
          createdAt: string;
          draftAttempts: number;
          draftedAt: string | null;
          draftLanguage: string | null;
          draftSlots: Json | null;
          dueAt: string;
          gmailMessageId: string | null;
          gmailThreadId: string | null;
          id: string;
          jobId: string;
          lastError: string | null;
          mainStack: string[];
          matchId: string | null;
          matchReasons: Json | null;
          maybeSent: boolean;
          postJobId: string;
          profileId: string | null;
          reason: string | null;
          roleKind: string | null;
          roleTitle: string | null;
          seniority: string | null;
          sentAt: string | null;
          source: string;
          status: string;
          subject: string | null;
          titleKey: string | null;
          toAddress: string;
          toNormalized: string;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          attachmentFilename?: string | null;
          attempts?: number;
          body?: string | null;
          claimedAt?: string | null;
          confirmed?: string[];
          createdAt?: string;
          draftAttempts?: number;
          draftedAt?: string | null;
          draftLanguage?: string | null;
          draftSlots?: Json | null;
          dueAt?: string;
          gmailMessageId?: string | null;
          gmailThreadId?: string | null;
          id?: string;
          jobId: string;
          lastError?: string | null;
          mainStack?: string[];
          matchId?: string | null;
          matchReasons?: Json | null;
          maybeSent?: boolean;
          postJobId: string;
          profileId?: string | null;
          reason?: string | null;
          roleKind?: string | null;
          roleTitle?: string | null;
          seniority?: string | null;
          sentAt?: string | null;
          source: string;
          status?: string;
          subject?: string | null;
          titleKey?: string | null;
          toAddress: string;
          toNormalized: string;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          attachmentFilename?: string | null;
          attempts?: number;
          body?: string | null;
          claimedAt?: string | null;
          confirmed?: string[];
          createdAt?: string;
          draftAttempts?: number;
          draftedAt?: string | null;
          draftLanguage?: string | null;
          draftSlots?: Json | null;
          dueAt?: string;
          gmailMessageId?: string | null;
          gmailThreadId?: string | null;
          id?: string;
          jobId?: string;
          lastError?: string | null;
          mainStack?: string[];
          matchId?: string | null;
          matchReasons?: Json | null;
          maybeSent?: boolean;
          postJobId?: string;
          profileId?: string | null;
          reason?: string | null;
          roleKind?: string | null;
          roleTitle?: string | null;
          seniority?: string | null;
          sentAt?: string | null;
          source?: string;
          status?: string;
          subject?: string | null;
          titleKey?: string | null;
          toAddress?: string;
          toNormalized?: string;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'email_sends_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'email_sends_matchId_fkey';
            columns: ['matchId'];
            isOneToOne: false;
            referencedRelation: 'job_matches';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'email_sends_postJobId_fkey';
            columns: ['postJobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'email_sends_profileId_fkey';
            columns: ['profileId'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'email_sends_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      email_settings: {
        Row: {
          createdAt: string;
          dailyCap: number;
          otherLanguages: string;
          paused: boolean;
          pausedAt: string | null;
          pausedReason: string | null;
          profileOrder: string[];
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          dailyCap?: number;
          otherLanguages?: string;
          paused?: boolean;
          pausedAt?: string | null;
          pausedReason?: string | null;
          profileOrder?: string[];
          updatedAt?: string;
          userId: string;
        };
        Update: {
          createdAt?: string;
          dailyCap?: number;
          otherLanguages?: string;
          paused?: boolean;
          pausedAt?: string | null;
          pausedReason?: string | null;
          profileOrder?: string[];
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'email_settings_userId_fkey';
            columns: ['userId'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      email_templates: {
        Row: {
          body: string;
          createdAt: string;
          id: string;
          language: string;
          profileId: string | null;
          subject: string;
          translated: boolean;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          createdAt?: string;
          id?: string;
          language?: string;
          profileId?: string | null;
          subject: string;
          translated?: boolean;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          body?: string;
          createdAt?: string;
          id?: string;
          language?: string;
          profileId?: string | null;
          subject?: string;
          translated?: boolean;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'email_templates_profileId_userId_fkey';
            columns: ['profileId', 'userId'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id', 'userId'];
          },
          {
            foreignKeyName: 'email_templates_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      engagements: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          firstSeenAt?: string;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      exchange_rates: {
        Row: {
          currency: string;
          fetchedAt: string;
          perUsd: number;
        };
        ComputedFields: never;
        Insert: {
          currency: string;
          fetchedAt: string;
          perUsd: number;
        };
        Update: {
          currency?: string;
          fetchedAt?: string;
          perUsd?: number;
        };
        Relationships: [];
      };
      fact_reports: {
        Row: {
          createdAt: string;
          extractionId: string | null;
          field: string;
          id: string;
          jobId: string;
          listingValue: Json | null;
          note: string | null;
          processorValue: Json | null;
          proposedValue: string;
          quote: string | null;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          extractionId?: string | null;
          field: string;
          id?: string;
          jobId: string;
          listingValue?: Json | null;
          note?: string | null;
          processorValue?: Json | null;
          proposedValue: string;
          quote?: string | null;
          userId: string;
        };
        Update: {
          createdAt?: string;
          extractionId?: string | null;
          field?: string;
          id?: string;
          jobId?: string;
          listingValue?: Json | null;
          note?: string | null;
          processorValue?: Json | null;
          proposedValue?: string;
          quote?: string | null;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'fact_reports_extractionId_fkey';
            columns: ['extractionId'];
            isOneToOne: false;
            referencedRelation: 'job_extractions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fact_reports_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fact_reports_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      gmail_connections: {
        Row: {
          address: string;
          connectedAt: string;
          createdAt: string;
          expiresAt: string | null;
          refreshTokenCiphertext: string;
          revokedAt: string | null;
          scopes: string[];
          sendingSince: string | null;
          status: string;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          address: string;
          connectedAt: string;
          createdAt?: string;
          expiresAt?: string | null;
          refreshTokenCiphertext: string;
          revokedAt?: string | null;
          scopes: string[];
          sendingSince?: string | null;
          status: string;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          address?: string;
          connectedAt?: string;
          createdAt?: string;
          expiresAt?: string | null;
          refreshTokenCiphertext?: string;
          revokedAt?: string | null;
          scopes?: string[];
          sendingSince?: string | null;
          status?: string;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'gmail_connections_userId_fkey';
            columns: ['userId'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      indeed_markets: {
        Row: {
          countryCode: string;
          mainRemote: boolean;
          remoteLocation: string;
          site: string;
        };
        ComputedFields: never;
        Insert: {
          countryCode: string;
          mainRemote?: boolean;
          remoteLocation?: string;
          site: string;
        };
        Update: {
          countryCode?: string;
          mainRemote?: boolean;
          remoteLocation?: string;
          site?: string;
        };
        Relationships: [];
      };
      iso_currencies: {
        Row: {
          code: string;
          label: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          label: string;
        };
        Update: {
          code?: string;
          label?: string;
        };
        Relationships: [];
      };
      iso_languages: {
        Row: {
          code: string;
          label: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          label: string;
        };
        Update: {
          code?: string;
          label?: string;
        };
        Relationships: [];
      };
      job_decisions: {
        Row: {
          createdAt: string;
          decidedAt: string;
          id: string;
          jobId: string;
          matchSnapshot: Json | null;
          note: string | null;
          placeSources: string[] | null;
          reason: string | null;
          source: string;
          status: string;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          decidedAt?: string;
          id?: string;
          jobId: string;
          matchSnapshot?: Json | null;
          note?: string | null;
          placeSources?: string[] | null;
          reason?: string | null;
          source?: string;
          status: string;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          createdAt?: string;
          decidedAt?: string;
          id?: string;
          jobId?: string;
          matchSnapshot?: Json | null;
          note?: string | null;
          placeSources?: string[] | null;
          reason?: string | null;
          source?: string;
          status?: string;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'job_decisions_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'job_decisions_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      job_extractions: {
        Row: {
          arrangement: string | null;
          cityIds: string[];
          contractType: string | null;
          costUsd: number;
          countryCodes: string[];
          createdAt: string;
          data: NonNullable<Json>;
          decisionModel: string | null;
          docType: string;
          engagement: string | null;
          extractionModel: string;
          id: string;
          inputHash: string;
          isSoftwareEngineeringRole: boolean | null;
          jobId: string;
          mainStackTags: string[];
          needsReview: boolean;
          niceTags: string[];
          promptHash: string;
          regionCodes: string[];
          requiredTags: string[];
          roleKind: string | null;
          salaryCurrency: string | null;
          salaryMax: number | null;
          salaryMin: number | null;
          salaryPeriod: string | null;
          schemaVersion: number;
          seniority: string | null;
          techTags: string[];
          verdict: string | null;
          verdictConfidence: string | null;
          verdictReason: string | null;
          worldwide: boolean;
        };
        ComputedFields: never;
        Insert: {
          arrangement?: string | null;
          cityIds: string[];
          contractType?: string | null;
          costUsd: number;
          countryCodes: string[];
          createdAt?: string;
          data: NonNullable<Json>;
          decisionModel?: string | null;
          docType?: string;
          engagement?: string | null;
          extractionModel: string;
          id: string;
          inputHash: string;
          isSoftwareEngineeringRole?: boolean | null;
          jobId: string;
          mainStackTags: string[];
          needsReview: boolean;
          niceTags?: string[];
          promptHash: string;
          regionCodes: string[];
          requiredTags?: string[];
          roleKind?: string | null;
          salaryCurrency?: string | null;
          salaryMax?: number | null;
          salaryMin?: number | null;
          salaryPeriod?: string | null;
          schemaVersion: number;
          seniority?: string | null;
          techTags: string[];
          verdict?: string | null;
          verdictConfidence?: string | null;
          verdictReason?: string | null;
          worldwide: boolean;
        };
        Update: {
          arrangement?: string | null;
          cityIds?: string[];
          contractType?: string | null;
          costUsd?: number;
          countryCodes?: string[];
          createdAt?: string;
          data?: NonNullable<Json>;
          decisionModel?: string | null;
          docType?: string;
          engagement?: string | null;
          extractionModel?: string;
          id?: string;
          inputHash?: string;
          isSoftwareEngineeringRole?: boolean | null;
          jobId?: string;
          mainStackTags?: string[];
          needsReview?: boolean;
          niceTags?: string[];
          promptHash?: string;
          regionCodes?: string[];
          requiredTags?: string[];
          roleKind?: string | null;
          salaryCurrency?: string | null;
          salaryMax?: number | null;
          salaryMin?: number | null;
          salaryPeriod?: string | null;
          schemaVersion?: number;
          seniority?: string | null;
          techTags?: string[];
          verdict?: string | null;
          verdictConfidence?: string | null;
          verdictReason?: string | null;
          worldwide?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'job_extractions_arrangement_fkey';
            columns: ['arrangement'];
            isOneToOne: false;
            referencedRelation: 'arrangements';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'job_extractions_contractType_fkey';
            columns: ['contractType'];
            isOneToOne: false;
            referencedRelation: 'contract_types';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'job_extractions_engagement_fkey';
            columns: ['engagement'];
            isOneToOne: false;
            referencedRelation: 'engagements';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'job_extractions_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'job_extractions_roleKind_fkey';
            columns: ['roleKind'];
            isOneToOne: false;
            referencedRelation: 'role_kinds';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'job_extractions_seniority_fkey';
            columns: ['seniority'];
            isOneToOne: false;
            referencedRelation: 'seniorities';
            referencedColumns: ['code'];
          },
        ];
      };
      job_fact_conflicts: {
        Row: {
          createdAt: string;
          descriptionValue: NonNullable<Json>;
          extractionId: string;
          field: string;
          id: string;
          jobId: string;
          listingValue: NonNullable<Json>;
          quote: string;
          winner: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          descriptionValue: NonNullable<Json>;
          extractionId: string;
          field: string;
          id: string;
          jobId: string;
          listingValue: NonNullable<Json>;
          quote: string;
          winner: string;
        };
        Update: {
          createdAt?: string;
          descriptionValue?: NonNullable<Json>;
          extractionId?: string;
          field?: string;
          id?: string;
          jobId?: string;
          listingValue?: NonNullable<Json>;
          quote?: string;
          winner?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'job_fact_conflicts_extractionId_fkey';
            columns: ['extractionId'];
            isOneToOne: false;
            referencedRelation: 'job_extractions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'job_fact_conflicts_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
        ];
      };
      job_facts: {
        Row: {
          builtAt: string;
          closed: boolean;
          createdAt: string;
          extractionId: string;
          facts: NonNullable<Json>;
          factsHash: string;
          factsVersion: number;
          inputVersion: number;
          jobId: string;
          updatedAt: string;
        };
        ComputedFields: never;
        Insert: {
          builtAt: string;
          closed: boolean;
          createdAt?: string;
          extractionId: string;
          facts: NonNullable<Json>;
          factsHash: string;
          factsVersion: number;
          inputVersion?: number;
          jobId: string;
          updatedAt?: string;
        };
        Update: {
          builtAt?: string;
          closed?: boolean;
          createdAt?: string;
          extractionId?: string;
          facts?: NonNullable<Json>;
          factsHash?: string;
          factsVersion?: number;
          inputVersion?: number;
          jobId?: string;
          updatedAt?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'job_facts_extractionId_fkey';
            columns: ['extractionId'];
            isOneToOne: false;
            referencedRelation: 'job_extractions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'job_facts_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: true;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
        ];
      };
      job_matches: {
        Row: {
          checks: NonNullable<Json>;
          createdAt: string;
          decidedAt: string;
          eligibilityVersion: number | null;
          extractionId: string;
          factsHash: string | null;
          fitSources: string[] | null;
          id: string;
          jobId: string;
          locationRank: number | null;
          locationTier: number | null;
          matcherVersion: number;
          outcome: string;
          placeFirstSeenAt: string | null;
          placePostedAt: string | null;
          profileId: string;
          profileVersion: number | null;
          reviewField: string | null;
          reviewRule: string | null;
          stackMissing: number | null;
          unverified: boolean;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          checks: NonNullable<Json>;
          createdAt?: string;
          decidedAt: string;
          eligibilityVersion?: number | null;
          extractionId: string;
          factsHash?: string | null;
          fitSources?: string[] | null;
          id: string;
          jobId: string;
          locationRank?: number | null;
          locationTier?: number | null;
          matcherVersion: number;
          outcome: string;
          placeFirstSeenAt?: string | null;
          placePostedAt?: string | null;
          profileId: string;
          profileVersion?: number | null;
          reviewField?: string | null;
          reviewRule?: string | null;
          stackMissing?: number | null;
          unverified: boolean;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          checks?: NonNullable<Json>;
          createdAt?: string;
          decidedAt?: string;
          eligibilityVersion?: number | null;
          extractionId?: string;
          factsHash?: string | null;
          fitSources?: string[] | null;
          id?: string;
          jobId?: string;
          locationRank?: number | null;
          locationTier?: number | null;
          matcherVersion?: number;
          outcome?: string;
          placeFirstSeenAt?: string | null;
          placePostedAt?: string | null;
          profileId?: string;
          profileVersion?: number | null;
          reviewField?: string | null;
          reviewRule?: string | null;
          stackMissing?: number | null;
          unverified?: boolean;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'job_matches_extractionId_fkey';
            columns: ['extractionId'];
            isOneToOne: false;
            referencedRelation: 'job_extractions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'job_matches_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'job_matches_profileId_userId_fkey';
            columns: ['profileId', 'userId'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id', 'userId'];
          },
          {
            foreignKeyName: 'job_matches_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      job_views: {
        Row: {
          id: string;
          jobId: string;
          userId: string;
          viewedAt: string;
        };
        ComputedFields: never;
        Insert: {
          id?: string;
          jobId: string;
          userId: string;
          viewedAt?: string;
        };
        Update: {
          id?: string;
          jobId?: string;
          userId?: string;
          viewedAt?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'job_views_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'job_views_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      junk_flags: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          firstSeenAt?: string;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      linkedin_search_splits: {
        Row: {
          createdAt: string;
          groupKey: string;
          parts: number;
          splitAt: string;
          updatedAt: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          groupKey: string;
          parts: number;
          splitAt: string;
          updatedAt?: string;
        };
        Update: {
          createdAt?: string;
          groupKey?: string;
          parts?: number;
          splitAt?: string;
          updatedAt?: string;
        };
        Relationships: [];
      };
      match_check_runs: {
        Row: {
          clean: boolean | null;
          counts: Json | null;
          error: string | null;
          examples: Json | null;
          finishedAt: string | null;
          id: string;
          kind: string;
          startedAt: string;
        };
        ComputedFields: never;
        Insert: {
          clean?: boolean | null;
          counts?: Json | null;
          error?: string | null;
          examples?: Json | null;
          finishedAt?: string | null;
          id: string;
          kind: string;
          startedAt: string;
        };
        Update: {
          clean?: boolean | null;
          counts?: Json | null;
          error?: string | null;
          examples?: Json | null;
          finishedAt?: string | null;
          id?: string;
          kind?: string;
          startedAt?: string;
        };
        Relationships: [];
      };
      match_requests: {
        Row: {
          attempts: number;
          claimedUntil: string | null;
          createdAt: string;
          failedAt: string | null;
          force: boolean;
          id: string;
          jobId: string | null;
          kind: string;
          lastError: string | null;
          notBefore: string | null;
          position: number;
          priority: number;
          profileId: string | null;
          reason: string;
          seq: number;
          target: string;
          updatedAt: string;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          claimedUntil?: string | null;
          createdAt?: string;
          failedAt?: string | null;
          force?: boolean;
          id: string;
          jobId?: string | null;
          kind: string;
          lastError?: string | null;
          notBefore?: string | null;
          position?: number;
          priority?: number;
          profileId?: string | null;
          reason: string;
          seq?: number;
          target: string;
          updatedAt?: string;
        };
        Update: {
          attempts?: number;
          claimedUntil?: string | null;
          createdAt?: string;
          failedAt?: string | null;
          force?: boolean;
          id?: string;
          jobId?: string | null;
          kind?: string;
          lastError?: string | null;
          notBefore?: string | null;
          position?: number;
          priority?: number;
          profileId?: string | null;
          reason?: string;
          seq?: number;
          target?: string;
          updatedAt?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'match_requests_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'match_requests_profileId_fkey';
            columns: ['profileId'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      match_reviews: {
        Row: {
          choice: string;
          createdAt: string;
          field: string;
          id: string;
          jobId: string;
          matchId: string;
          note: string | null;
          profileId: string;
          profileVersion: number | null;
          rule: string;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          choice: string;
          createdAt?: string;
          field: string;
          id?: string;
          jobId: string;
          matchId: string;
          note?: string | null;
          profileId: string;
          profileVersion?: number | null;
          rule: string;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          choice?: string;
          createdAt?: string;
          field?: string;
          id?: string;
          jobId?: string;
          matchId?: string;
          note?: string | null;
          profileId?: string;
          profileVersion?: number | null;
          rule?: string;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'match_reviews_matchId_fkey';
            columns: ['matchId'];
            isOneToOne: false;
            referencedRelation: 'job_matches';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'match_reviews_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      match_rules: {
        Row: {
          createdAt: string;
          factsVersion: number;
          id: number;
          matcherVersion: number;
          updatedAt: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          factsVersion: number;
          id?: number;
          matcherVersion: number;
          updatedAt?: string;
        };
        Update: {
          createdAt?: string;
          factsVersion?: number;
          id?: number;
          matcherVersion?: number;
          updatedAt?: string;
        };
        Relationships: [];
      };
      normalized_job_sources: {
        Row: {
          id: string;
          jobId: string;
          linkedAt: string;
          normalizedVersionId: string;
          rawItemId: string;
        };
        ComputedFields: never;
        Insert: {
          id: string;
          jobId: string;
          linkedAt: string;
          normalizedVersionId: string;
          rawItemId: string;
        };
        Update: {
          id?: string;
          jobId?: string;
          linkedAt?: string;
          normalizedVersionId?: string;
          rawItemId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'normalized_job_sources_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'normalized_job_sources_normalizedVersionId_fkey';
            columns: ['normalizedVersionId'];
            isOneToOne: false;
            referencedRelation: 'normalized_versions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'normalized_job_sources_rawItemId_fkey';
            columns: ['rawItemId'];
            isOneToOne: true;
            referencedRelation: 'raw_items';
            referencedColumns: ['id'];
          },
        ];
      };
      normalized_jobs: {
        Row: {
          applicantCount: number | null;
          applicantTrackingSystem: string | null;
          applyUrl: string | null;
          city: string | null;
          closed: boolean;
          companyId: string | null;
          companyName: string | null;
          companyUrl: string | null;
          contractType: string | null;
          countryCode: string | null;
          createdAt: string;
          currentExtractionId: string | null;
          descriptionHtml: string | null;
          descriptionText: string | null;
          employmentType: string | null;
          experienceLevel: string | null;
          expiresAt: string | null;
          factsInputVersion: number;
          fieldSources: NonNullable<Json>;
          firstSeenAt: string;
          geoId: string | null;
          id: string;
          jobKey: string;
          kind: string;
          lastSeenAt: string;
          linkKeys: string[];
          listingState: string | null;
          location: string | null;
          mergedIntoId: string | null;
          mergeReason: string | null;
          normalizerVersion: number;
          parentJobId: string | null;
          places: Json | null;
          postedAt: string | null;
          posterName: string | null;
          posterProfileUrl: string | null;
          posterType: string | null;
          postingUrl: string;
          postSources: Json | null;
          processedAt: string | null;
          processingAttempts: number;
          processingError: string | null;
          processingReason: string | null;
          processingRequestedAt: string | null;
          processingSkip: Json | null;
          processingStartedAt: string | null;
          processingStatus: string | null;
          publishedAt: string | null;
          regionCode: string | null;
          remoteAllowed: boolean | null;
          roleKey: string | null;
          salaryCurrency: string | null;
          salaryMax: number | null;
          salaryMin: number | null;
          salaryPeriod: string | null;
          salaryProvidedByEmployer: boolean | null;
          salaryText: string | null;
          sector: string | null;
          state: string | null;
          status: string;
          title: string | null;
          updatedAt: string;
          workplaceType: string | null;
          job_in_match_set: boolean | null;
        };
        ComputedFields: 'job_in_match_set';
        Insert: {
          applicantCount?: number | null;
          applicantTrackingSystem?: string | null;
          applyUrl?: string | null;
          city?: string | null;
          closed: boolean;
          companyId?: string | null;
          companyName?: string | null;
          companyUrl?: string | null;
          contractType?: string | null;
          countryCode?: string | null;
          createdAt?: string;
          currentExtractionId?: string | null;
          descriptionHtml?: string | null;
          descriptionText?: string | null;
          employmentType?: string | null;
          experienceLevel?: string | null;
          expiresAt?: string | null;
          factsInputVersion?: number;
          fieldSources: NonNullable<Json>;
          firstSeenAt: string;
          geoId?: string | null;
          id: string;
          jobKey: string;
          kind: string;
          lastSeenAt: string;
          linkKeys?: string[];
          listingState?: string | null;
          location?: string | null;
          mergedIntoId?: string | null;
          mergeReason?: string | null;
          normalizerVersion: number;
          parentJobId?: string | null;
          places?: Json | null;
          postedAt?: string | null;
          posterName?: string | null;
          posterProfileUrl?: string | null;
          posterType?: string | null;
          postingUrl: string;
          postSources?: Json | null;
          processedAt?: string | null;
          processingAttempts?: number;
          processingError?: string | null;
          processingReason?: string | null;
          processingRequestedAt?: string | null;
          processingSkip?: Json | null;
          processingStartedAt?: string | null;
          processingStatus?: string | null;
          publishedAt?: string | null;
          regionCode?: string | null;
          remoteAllowed?: boolean | null;
          roleKey?: string | null;
          salaryCurrency?: string | null;
          salaryMax?: number | null;
          salaryMin?: number | null;
          salaryPeriod?: string | null;
          salaryProvidedByEmployer?: boolean | null;
          salaryText?: string | null;
          sector?: string | null;
          state?: string | null;
          status: string;
          title?: string | null;
          updatedAt?: string;
          workplaceType?: string | null;
        };
        Update: {
          applicantCount?: number | null;
          applicantTrackingSystem?: string | null;
          applyUrl?: string | null;
          city?: string | null;
          closed?: boolean;
          companyId?: string | null;
          companyName?: string | null;
          companyUrl?: string | null;
          contractType?: string | null;
          countryCode?: string | null;
          createdAt?: string;
          currentExtractionId?: string | null;
          descriptionHtml?: string | null;
          descriptionText?: string | null;
          employmentType?: string | null;
          experienceLevel?: string | null;
          expiresAt?: string | null;
          factsInputVersion?: number;
          fieldSources?: NonNullable<Json>;
          firstSeenAt?: string;
          geoId?: string | null;
          id?: string;
          jobKey?: string;
          kind?: string;
          lastSeenAt?: string;
          linkKeys?: string[];
          listingState?: string | null;
          location?: string | null;
          mergedIntoId?: string | null;
          mergeReason?: string | null;
          normalizerVersion?: number;
          parentJobId?: string | null;
          places?: Json | null;
          postedAt?: string | null;
          posterName?: string | null;
          posterProfileUrl?: string | null;
          posterType?: string | null;
          postingUrl?: string;
          postSources?: Json | null;
          processedAt?: string | null;
          processingAttempts?: number;
          processingError?: string | null;
          processingReason?: string | null;
          processingRequestedAt?: string | null;
          processingSkip?: Json | null;
          processingStartedAt?: string | null;
          processingStatus?: string | null;
          publishedAt?: string | null;
          regionCode?: string | null;
          remoteAllowed?: boolean | null;
          roleKey?: string | null;
          salaryCurrency?: string | null;
          salaryMax?: number | null;
          salaryMin?: number | null;
          salaryPeriod?: string | null;
          salaryProvidedByEmployer?: boolean | null;
          salaryText?: string | null;
          sector?: string | null;
          state?: string | null;
          status?: string;
          title?: string | null;
          updatedAt?: string;
          workplaceType?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'normalized_jobs_companyId_fkey';
            columns: ['companyId'];
            isOneToOne: false;
            referencedRelation: 'companies';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'normalized_jobs_currentExtractionId_fkey';
            columns: ['currentExtractionId'];
            isOneToOne: false;
            referencedRelation: 'job_extractions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'normalized_jobs_mergedIntoId_fkey';
            columns: ['mergedIntoId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'normalized_jobs_parentJobId_fkey';
            columns: ['parentJobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
        ];
      };
      normalized_versions: {
        Row: {
          createdAt: string;
          foldBlockKey: string | null;
          id: string;
          jobKey: string | null;
          normalizerVersion: number;
          rawVersionId: string;
          reason: string | null;
          record: Json | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          foldBlockKey?: string | null;
          id: string;
          jobKey?: string | null;
          normalizerVersion: number;
          rawVersionId: string;
          reason?: string | null;
          record?: Json | null;
          status: string;
        };
        Update: {
          createdAt?: string;
          foldBlockKey?: string | null;
          id?: string;
          jobKey?: string | null;
          normalizerVersion?: number;
          rawVersionId?: string;
          reason?: string | null;
          record?: Json | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'normalized_versions_rawVersionId_fkey';
            columns: ['rawVersionId'];
            isOneToOne: false;
            referencedRelation: 'raw_item_versions';
            referencedColumns: ['id'];
          },
        ];
      };
      post_rescues: {
        Row: {
          createdAt: string;
          id: string;
          jobId: string;
          note: string | null;
          origin: string;
          snapshot: NonNullable<Json>;
          undoneAt: string | null;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          id?: string;
          jobId: string;
          note?: string | null;
          origin: string;
          snapshot: NonNullable<Json>;
          undoneAt?: string | null;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          createdAt?: string;
          id?: string;
          jobId?: string;
          note?: string | null;
          origin?: string;
          snapshot?: NonNullable<Json>;
          undoneAt?: string | null;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'post_rescues_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'post_rescues_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      processing_attempts: {
        Row: {
          cachedInputTokens: number;
          costUsd: number;
          createdAt: string;
          docType: string;
          error: string | null;
          eval: boolean;
          extractionId: string | null;
          id: string;
          inputTokens: number;
          jobId: string | null;
          latencyMs: number;
          model: string;
          outcome: string;
          outputTokens: number;
          providerRequestId: string | null;
          quoteFailures: number;
          step: string;
          turns: Json | null;
        };
        ComputedFields: never;
        Insert: {
          cachedInputTokens: number;
          costUsd: number;
          createdAt?: string;
          docType?: string;
          error?: string | null;
          eval?: boolean;
          extractionId?: string | null;
          id: string;
          inputTokens: number;
          jobId?: string | null;
          latencyMs: number;
          model: string;
          outcome: string;
          outputTokens: number;
          providerRequestId?: string | null;
          quoteFailures?: number;
          step: string;
          turns?: Json | null;
        };
        Update: {
          cachedInputTokens?: number;
          costUsd?: number;
          createdAt?: string;
          docType?: string;
          error?: string | null;
          eval?: boolean;
          extractionId?: string | null;
          id?: string;
          inputTokens?: number;
          jobId?: string | null;
          latencyMs?: number;
          model?: string;
          outcome?: string;
          outputTokens?: number;
          providerRequestId?: string | null;
          quoteFailures?: number;
          step?: string;
          turns?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: 'processing_attempts_extractionId_fkey';
            columns: ['extractionId'];
            isOneToOne: false;
            referencedRelation: 'job_extractions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'processing_attempts_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
        ];
      };
      profile_query_search_builders: {
        Row: {
          createdAt: string;
          id: string;
          profileId: string;
          queryId: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          id: string;
          profileId: string;
          queryId: string;
        };
        Update: {
          createdAt?: string;
          id?: string;
          profileId?: string;
          queryId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profile_query_search_builders_profileId_fkey';
            columns: ['profileId'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'profile_query_search_builders_queryId_fkey';
            columns: ['queryId'];
            isOneToOne: false;
            referencedRelation: 'query_search_builder';
            referencedColumns: ['id'];
          },
        ];
      };
      profile_setup_drafts: {
        Row: {
          answers: NonNullable<Json>;
          createdAt: string;
          id: string;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          answers: NonNullable<Json>;
          createdAt?: string;
          id: string;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          answers?: NonNullable<Json>;
          createdAt?: string;
          id?: string;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profile_setup_drafts_userId_fkey';
            columns: ['userId'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      profile_skills: {
        Row: {
          createdAt: string;
          id: string;
          isMain: boolean;
          profileId: string;
          technology: string;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          id: string;
          isMain?: boolean;
          profileId: string;
          technology: string;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          createdAt?: string;
          id?: string;
          isMain?: boolean;
          profileId?: string;
          technology?: string;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profile_skills_profileId_userId_fkey';
            columns: ['profileId', 'userId'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id', 'userId'];
          },
          {
            foreignKeyName: 'profile_skills_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      profiles: {
        Row: {
          acceptedCurrencies: string[];
          acceptsAnyCurrency: boolean;
          acceptsOtherPostingLanguages: boolean;
          boardSearch: boolean;
          boardSearchOnAt: string | null;
          contractTypes: string[];
          createdAt: string;
          engagements: string[];
          id: string;
          indeedSearch: boolean;
          indeedSearchOnAt: string | null;
          languages: NonNullable<Json>;
          locations: NonNullable<Json>;
          matchVersion: number;
          noticePeriodDays: number;
          position: string;
          postSearch: boolean;
          postSearchOnAt: string | null;
          prefilterCheckedVersion: number | null;
          publishedAt: string | null;
          remoteAlsoOk: NonNullable<Json>;
          resumeFilename: string | null;
          resumeKey: string | null;
          resumeSha256: string | null;
          resumeSizeBytes: number | null;
          resumeUploadedAt: string | null;
          salaryCurrency: string | null;
          salaryMax: number | null;
          salaryMin: number | null;
          salaryPeriod: string | null;
          searchesVersion: number | null;
          seniorities: string[];
          state: string;
          timezoneCurrent: number;
          timezoneMax: number;
          timezoneMin: number;
          updatedAt: string;
          userId: string;
          yearsOfExperience: number;
        };
        ComputedFields: never;
        Insert: {
          acceptedCurrencies?: string[];
          acceptsAnyCurrency?: boolean;
          acceptsOtherPostingLanguages?: boolean;
          boardSearch?: boolean;
          boardSearchOnAt?: string | null;
          contractTypes: string[];
          createdAt?: string;
          engagements: string[];
          id: string;
          indeedSearch?: boolean;
          indeedSearchOnAt?: string | null;
          languages: NonNullable<Json>;
          locations: NonNullable<Json>;
          matchVersion?: number;
          noticePeriodDays: number;
          position: string;
          postSearch?: boolean;
          postSearchOnAt?: string | null;
          prefilterCheckedVersion?: number | null;
          publishedAt?: string | null;
          remoteAlsoOk?: NonNullable<Json>;
          resumeFilename?: string | null;
          resumeKey?: string | null;
          resumeSha256?: string | null;
          resumeSizeBytes?: number | null;
          resumeUploadedAt?: string | null;
          salaryCurrency?: string | null;
          salaryMax?: number | null;
          salaryMin?: number | null;
          salaryPeriod?: string | null;
          searchesVersion?: number | null;
          seniorities: string[];
          state?: string;
          timezoneCurrent: number;
          timezoneMax: number;
          timezoneMin: number;
          updatedAt?: string;
          userId: string;
          yearsOfExperience: number;
        };
        Update: {
          acceptedCurrencies?: string[];
          acceptsAnyCurrency?: boolean;
          acceptsOtherPostingLanguages?: boolean;
          boardSearch?: boolean;
          boardSearchOnAt?: string | null;
          contractTypes?: string[];
          createdAt?: string;
          engagements?: string[];
          id?: string;
          indeedSearch?: boolean;
          indeedSearchOnAt?: string | null;
          languages?: NonNullable<Json>;
          locations?: NonNullable<Json>;
          matchVersion?: number;
          noticePeriodDays?: number;
          position?: string;
          postSearch?: boolean;
          postSearchOnAt?: string | null;
          prefilterCheckedVersion?: number | null;
          publishedAt?: string | null;
          remoteAlsoOk?: NonNullable<Json>;
          resumeFilename?: string | null;
          resumeKey?: string | null;
          resumeSha256?: string | null;
          resumeSizeBytes?: number | null;
          resumeUploadedAt?: string | null;
          salaryCurrency?: string | null;
          salaryMax?: number | null;
          salaryMin?: number | null;
          salaryPeriod?: string | null;
          searchesVersion?: number | null;
          seniorities?: string[];
          state?: string;
          timezoneCurrent?: number;
          timezoneMax?: number;
          timezoneMin?: number;
          updatedAt?: string;
          userId?: string;
          yearsOfExperience?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'profiles_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      query_search_builder: {
        Row: {
          associatedProfiles: number;
          channel: string;
          claimExpiresAt: string | null;
          claimRunId: string | null;
          claimWindowEnd: string | null;
          claimWindowStart: string | null;
          coveredUntil: string | null;
          createdAt: string;
          domain: string;
          experience: string;
          hash: string;
          id: string;
          isActive: boolean;
          isDeleted: boolean;
          keyword: string;
          location: string;
          params: NonNullable<Json>;
          pausedAt: string | null;
          technologies: string[];
          type: string;
          updatedAt: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          associatedProfiles?: number;
          channel: string;
          claimExpiresAt?: string | null;
          claimRunId?: string | null;
          claimWindowEnd?: string | null;
          claimWindowStart?: string | null;
          coveredUntil?: string | null;
          createdAt?: string;
          domain: string;
          experience: string;
          hash: string;
          id: string;
          isActive?: boolean;
          isDeleted?: boolean;
          keyword: string;
          location: string;
          params: NonNullable<Json>;
          pausedAt?: string | null;
          technologies: string[];
          type: string;
          updatedAt?: string;
          version: number;
        };
        Update: {
          associatedProfiles?: number;
          channel?: string;
          claimExpiresAt?: string | null;
          claimRunId?: string | null;
          claimWindowEnd?: string | null;
          claimWindowStart?: string | null;
          coveredUntil?: string | null;
          createdAt?: string;
          domain?: string;
          experience?: string;
          hash?: string;
          id?: string;
          isActive?: boolean;
          isDeleted?: boolean;
          keyword?: string;
          location?: string;
          params?: NonNullable<Json>;
          pausedAt?: string | null;
          technologies?: string[];
          type?: string;
          updatedAt?: string;
          version?: number;
        };
        Relationships: [];
      };
      raw_item_sightings: {
        Row: {
          attribution: string;
          batchId: string;
          id: string;
          observedAt: string;
          queryId: string | null;
          rank: number | null;
          rawItemId: string;
          versionId: string;
        };
        ComputedFields: never;
        Insert: {
          attribution: string;
          batchId: string;
          id: string;
          observedAt: string;
          queryId?: string | null;
          rank?: number | null;
          rawItemId: string;
          versionId: string;
        };
        Update: {
          attribution?: string;
          batchId?: string;
          id?: string;
          observedAt?: string;
          queryId?: string | null;
          rank?: number | null;
          rawItemId?: string;
          versionId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'raw_item_sightings_batchId_fkey';
            columns: ['batchId'];
            isOneToOne: false;
            referencedRelation: 'collection_batches';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'raw_item_sightings_queryId_fkey';
            columns: ['queryId'];
            isOneToOne: false;
            referencedRelation: 'query_search_builder';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'raw_item_sightings_rawItemId_fkey';
            columns: ['rawItemId'];
            isOneToOne: false;
            referencedRelation: 'raw_items';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'raw_item_sightings_versionId_fkey';
            columns: ['versionId'];
            isOneToOne: false;
            referencedRelation: 'raw_item_versions';
            referencedColumns: ['id'];
          },
        ];
      };
      raw_item_versions: {
        Row: {
          contentHash: string;
          createdAt: string;
          firstBatchId: string;
          firstSeenAt: string;
          id: string;
          lastSeenAt: string;
          payload: NonNullable<Json>;
          rawItemId: string;
        };
        ComputedFields: never;
        Insert: {
          contentHash: string;
          createdAt?: string;
          firstBatchId: string;
          firstSeenAt: string;
          id: string;
          lastSeenAt: string;
          payload: NonNullable<Json>;
          rawItemId: string;
        };
        Update: {
          contentHash?: string;
          createdAt?: string;
          firstBatchId?: string;
          firstSeenAt?: string;
          id?: string;
          lastSeenAt?: string;
          payload?: NonNullable<Json>;
          rawItemId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'raw_item_versions_firstBatchId_fkey';
            columns: ['firstBatchId'];
            isOneToOne: false;
            referencedRelation: 'collection_batches';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'raw_item_versions_rawItemId_fkey';
            columns: ['rawItemId'];
            isOneToOne: false;
            referencedRelation: 'raw_items';
            referencedColumns: ['id'];
          },
        ];
      };
      raw_items: {
        Row: {
          channel: string;
          firstSeenAt: string;
          id: string;
          kind: string;
          lastSeenAt: string;
          latestVersionId: string | null;
          sourceKey: string;
        };
        ComputedFields: never;
        Insert: {
          channel: string;
          firstSeenAt: string;
          id: string;
          kind: string;
          lastSeenAt: string;
          latestVersionId?: string | null;
          sourceKey: string;
        };
        Update: {
          channel?: string;
          firstSeenAt?: string;
          id?: string;
          kind?: string;
          lastSeenAt?: string;
          latestVersionId?: string | null;
          sourceKey?: string;
        };
        Relationships: [];
      };
      region_countries: {
        Row: {
          countryCode: string;
          regionCode: string;
        };
        ComputedFields: never;
        Insert: {
          countryCode: string;
          regionCode: string;
        };
        Update: {
          countryCode?: string;
          regionCode?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'region_countries_countryCode_fkey';
            columns: ['countryCode'];
            isOneToOne: false;
            referencedRelation: 'countries';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'region_countries_regionCode_fkey';
            columns: ['regionCode'];
            isOneToOne: false;
            referencedRelation: 'regions';
            referencedColumns: ['code'];
          },
        ];
      };
      regions: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          firstSeenAt?: string;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      role_kinds: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          firstSeenAt: string;
          isEngineering: boolean;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          firstSeenAt: string;
          isEngineering?: boolean;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          firstSeenAt?: string;
          isEngineering?: boolean;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      search_resumes: {
        Row: {
          resumedAt: string;
          scope: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          resumedAt: string;
          scope: string;
          userId: string;
        };
        Update: {
          resumedAt?: string;
          scope?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'search_resumes_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      search_segment_runs: {
        Row: {
          apifyRunId: string | null;
          capped: boolean;
          channel: string;
          costFinalAt: string | null;
          costMicroUsd: number | null;
          error: string | null;
          fetched: number;
          finishedAt: string;
          id: string;
          perQuery: NonNullable<Json>;
          queryIds: string[];
          searchTotals: Json | null;
          segmentHash: string;
          segmentKey: string;
          startedAt: string;
          status: string;
          truncatedQueryIds: string[];
          windowEnd: string;
          windowStart: string;
        };
        ComputedFields: never;
        Insert: {
          apifyRunId?: string | null;
          capped: boolean;
          channel: string;
          costFinalAt?: string | null;
          costMicroUsd?: number | null;
          error?: string | null;
          fetched: number;
          finishedAt: string;
          id: string;
          perQuery: NonNullable<Json>;
          queryIds: string[];
          searchTotals?: Json | null;
          segmentHash: string;
          segmentKey: string;
          startedAt: string;
          status: string;
          truncatedQueryIds: string[];
          windowEnd: string;
          windowStart: string;
        };
        Update: {
          apifyRunId?: string | null;
          capped?: boolean;
          channel?: string;
          costFinalAt?: string | null;
          costMicroUsd?: number | null;
          error?: string | null;
          fetched?: number;
          finishedAt?: string;
          id?: string;
          perQuery?: NonNullable<Json>;
          queryIds?: string[];
          searchTotals?: Json | null;
          segmentHash?: string;
          segmentKey?: string;
          startedAt?: string;
          status?: string;
          truncatedQueryIds?: string[];
          windowEnd?: string;
          windowStart?: string;
        };
        Relationships: [];
      };
      seniorities: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          firstSeenAt: string;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          firstSeenAt?: string;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      silenced_authors: {
        Row: {
          authorKey: string;
          createdAt: string;
          createdBy: string | null;
          evidence: Json | null;
          id: string;
          name: string | null;
          origin: string;
          reason: string;
        };
        ComputedFields: never;
        Insert: {
          authorKey: string;
          createdAt?: string;
          createdBy?: string | null;
          evidence?: Json | null;
          id: string;
          name?: string | null;
          origin: string;
          reason: string;
        };
        Update: {
          authorKey?: string;
          createdAt?: string;
          createdBy?: string | null;
          evidence?: Json | null;
          id?: string;
          name?: string | null;
          origin?: string;
          reason?: string;
        };
        Relationships: [];
      };
      tech_tags: {
        Row: {
          aliases: string[];
          approvedAt: string | null;
          code: string;
          family: string | null;
          firstSeenAt: string;
          implies: string[];
          isLanguage: boolean;
          label: string;
          occurrences: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          aliases: string[];
          approvedAt?: string | null;
          code: string;
          family?: string | null;
          firstSeenAt: string;
          implies: string[];
          isLanguage?: boolean;
          label: string;
          occurrences?: number;
          status: string;
        };
        Update: {
          aliases?: string[];
          approvedAt?: string | null;
          code?: string;
          family?: string | null;
          firstSeenAt?: string;
          implies?: string[];
          isLanguage?: boolean;
          label?: string;
          occurrences?: number;
          status?: string;
        };
        Relationships: [];
      };
      users: {
        Row: {
          acceptsSponsorship: boolean | null;
          address: Json | null;
          createdAt: string;
          eligibilityVersion: number;
          id: string;
          name: string | null;
          residenceCountry: string | null;
          updatedAt: string;
        };
        ComputedFields: never;
        Insert: {
          acceptsSponsorship?: boolean | null;
          address?: Json | null;
          createdAt?: string;
          eligibilityVersion?: number;
          id: string;
          name?: string | null;
          residenceCountry?: string | null;
          updatedAt?: string;
        };
        Update: {
          acceptsSponsorship?: boolean | null;
          address?: Json | null;
          createdAt?: string;
          eligibilityVersion?: number;
          id?: string;
          name?: string | null;
          residenceCountry?: string | null;
          updatedAt?: string;
        };
        Relationships: [];
      };
      webhook_callbacks: {
        Row: {
          createdAt: string;
          id: string;
          jobId: string | null;
          receivedAt: string;
          result: string;
          signature: string;
          type: string;
          updatedAt: string;
          userId: string;
          webhookId: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          id?: string;
          jobId?: string | null;
          receivedAt?: string;
          result: string;
          signature: string;
          type: string;
          updatedAt?: string;
          userId: string;
          webhookId: string;
        };
        Update: {
          createdAt?: string;
          id?: string;
          jobId?: string | null;
          receivedAt?: string;
          result?: string;
          signature?: string;
          type?: string;
          updatedAt?: string;
          userId?: string;
          webhookId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'webhook_callbacks_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'webhook_callbacks_webhookId_userId_fkey';
            columns: ['webhookId', 'userId'];
            isOneToOne: false;
            referencedRelation: 'webhooks';
            referencedColumns: ['id', 'userId'];
          },
        ];
      };
      webhook_deliveries: {
        Row: {
          attempts: number;
          createdAt: string;
          deliveredAt: string | null;
          emailSendId: string | null;
          id: string;
          jobId: string | null;
          kind: string;
          lastError: string | null;
          lastStatusCode: number | null;
          matchId: string | null;
          nextAttemptAt: string;
          payload: Json | null;
          profileId: string | null;
          status: string;
          trigger: string | null;
          updatedAt: string;
          userId: string;
          webhookId: string;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          createdAt?: string;
          deliveredAt?: string | null;
          emailSendId?: string | null;
          id?: string;
          jobId?: string | null;
          kind: string;
          lastError?: string | null;
          lastStatusCode?: number | null;
          matchId?: string | null;
          nextAttemptAt?: string;
          payload?: Json | null;
          profileId?: string | null;
          status?: string;
          trigger?: string | null;
          updatedAt?: string;
          userId: string;
          webhookId: string;
        };
        Update: {
          attempts?: number;
          createdAt?: string;
          deliveredAt?: string | null;
          emailSendId?: string | null;
          id?: string;
          jobId?: string | null;
          kind?: string;
          lastError?: string | null;
          lastStatusCode?: number | null;
          matchId?: string | null;
          nextAttemptAt?: string;
          payload?: Json | null;
          profileId?: string | null;
          status?: string;
          trigger?: string | null;
          updatedAt?: string;
          userId?: string;
          webhookId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'webhook_deliveries_emailSendId_fkey';
            columns: ['emailSendId'];
            isOneToOne: false;
            referencedRelation: 'email_sends';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'webhook_deliveries_jobId_fkey';
            columns: ['jobId'];
            isOneToOne: false;
            referencedRelation: 'normalized_jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'webhook_deliveries_matchId_fkey';
            columns: ['matchId'];
            isOneToOne: false;
            referencedRelation: 'job_matches';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'webhook_deliveries_profileId_userId_fkey';
            columns: ['profileId', 'userId'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id', 'userId'];
          },
          {
            foreignKeyName: 'webhook_deliveries_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'webhook_deliveries_webhookId_userId_fkey';
            columns: ['webhookId', 'userId'];
            isOneToOne: false;
            referencedRelation: 'webhooks';
            referencedColumns: ['id', 'userId'];
          },
        ];
      };
      webhooks: {
        Row: {
          consecutiveFailures: number;
          createdAt: string;
          disabledReason: string | null;
          enabled: boolean;
          enabledSince: string;
          id: string;
          lastFailureAt: string | null;
          lastSuccessAt: string | null;
          secret: string;
          updatedAt: string;
          url: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          consecutiveFailures?: number;
          createdAt?: string;
          disabledReason?: string | null;
          enabled?: boolean;
          enabledSince?: string;
          id?: string;
          lastFailureAt?: string | null;
          lastSuccessAt?: string | null;
          secret?: string;
          updatedAt?: string;
          url: string;
          userId: string;
        };
        Update: {
          consecutiveFailures?: number;
          createdAt?: string;
          disabledReason?: string | null;
          enabled?: boolean;
          enabledSince?: string;
          id?: string;
          lastFailureAt?: string | null;
          lastSuccessAt?: string | null;
          secret?: string;
          updatedAt?: string;
          url?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'webhooks_userId_fkey';
            columns: ['userId'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      work_authorizations: {
        Row: {
          createdAt: string;
          id: string;
          kind: string;
          place: string;
          updatedAt: string;
          userId: string;
        };
        ComputedFields: never;
        Insert: {
          createdAt?: string;
          id: string;
          kind: string;
          place: string;
          updatedAt?: string;
          userId: string;
        };
        Update: {
          createdAt?: string;
          id?: string;
          kind?: string;
          place?: string;
          updatedAt?: string;
          userId?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'work_authorizations_userId_fkey';
            columns: ['userId'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      assert_codes: {
        Args: { codes: string[]; field: string; list: string };
        Returns: undefined;
      };
      assert_languages: {
        Args: { field: string; langs: Json };
        Returns: undefined;
      };
      assert_places: {
        Args: { field: string; places: Json };
        Returns: undefined;
      };
      assert_remote_also_ok: {
        Args: { field: string; places: Json };
        Returns: undefined;
      };
      create_profile_from_draft: {
        Args: { p_profile: Json; p_profile_id: string; p_skills: Json };
        Returns: string;
      };
      create_profile_from_setup: {
        Args: { p_profile: Json; p_skills: Json };
        Returns: string;
      };
      drop_unseen_location_dismissal: {
        Args: { p_match: string };
        Returns: boolean;
      };
      effective_posted_at: {
        Args: {
          p_first_seen_at: string;
          p_posted_at: string;
          p_published_at: string;
        };
        Returns: string;
      };
      email_block_is_hold: { Args: { code: string }; Returns: boolean };
      email_claim: {
        Args: { p_id: string; p_sending_on: boolean };
        Returns: {
          reason: string;
          result: string;
        }[];
      };
      email_counted_sends: {
        Args: { p_after: string; p_until: string; p_user: string };
        Returns: number;
      };
      email_covering: {
        Args: { p_job: string; p_user: string };
        Returns: Json;
      };
      email_default_placeholders: {
        Args: Record<PropertyKey, never>;
        Returns: string[];
      };
      email_default_template_text: {
        Args: Record<PropertyKey, never>;
        Returns: string;
      };
      email_defer_draft: {
        Args: { p_error: string; p_id: string };
        Returns: number;
      };
      email_delay_draft: {
        Args: { p_error: string; p_id: string };
        Returns: undefined;
      };
      email_enqueue_match: { Args: { p_match_id: string }; Returns: string };
      email_hand_block: {
        Args: {
          p_address: string;
          p_confirm?: string[];
          p_job: string;
          p_profile: string;
          p_row?: string;
          p_title: string;
          p_user: string;
        };
        Returns: string;
      };
      email_hand_cancel: { Args: { p_id: string }; Returns: boolean };
      email_hand_fit_blocked: {
        Args: { p_job: string; p_user: string };
        Returns: boolean;
      };
      email_hand_options: { Args: { p_job: string }; Returns: Json };
      email_hand_rescued: {
        Args: { p_job: string; p_user: string };
        Returns: boolean;
      };
      email_hand_retry: {
        Args: { p_job: string; p_user: string };
        Returns: boolean;
      };
      email_hand_send: {
        Args: {
          p_address: string;
          p_confirm?: string[];
          p_job: string;
          p_profile: string;
          p_title: string;
        };
        Returns: Json;
      };
      email_hand_unsure: {
        Args: { p_job: string; p_user: string };
        Returns: boolean;
      };
      email_hand_warnings: {
        Args: {
          p_address: string;
          p_job: string;
          p_row: string;
          p_title: string;
          p_user: string;
        };
        Returns: Json;
      };
      email_hold_no_gmail: { Args: { p_id: string }; Returns: undefined };
      email_list_due: { Args: { p_limit: number }; Returns: string[] };
      email_next_due: { Args: { p_user: string }; Returns: string };
      email_post_address_as_written: {
        Args: { p_address: string; p_job: string };
        Returns: string;
      };
      email_post_addresses: { Args: { p_job: string }; Returns: string[] };
      email_post_lock_key: {
        Args: { p_post: string; p_user: string };
        Returns: number;
      };
      email_preview_role: { Args: Record<PropertyKey, never>; Returns: string };
      email_profile_fit: {
        Args: { p_job: string; p_user: string };
        Returns: {
          fit: string;
          profileId: string;
        }[];
      };
      email_profile_for: {
        Args: { p_job: string; p_user: string };
        Returns: string;
      };
      email_record_draft: {
        Args: {
          p_hold?: string;
          p_id: string;
          p_language: string;
          p_questions: Json;
          p_slots: Json;
        };
        Returns: undefined;
      };
      email_record_engine_retry: {
        Args: { p_error: string; p_id: string };
        Returns: undefined;
      };
      email_record_failure: {
        Args: { p_error: string; p_id: string; p_retry_at?: string };
        Returns: undefined;
      };
      email_record_held: {
        Args: { p_id: string; p_reason: string };
        Returns: undefined;
      };
      email_record_sent: {
        Args: {
          p_body: string;
          p_filename: string;
          p_id: string;
          p_message_id: string;
          p_reasons: Json;
          p_subject: string;
          p_thread_id: string;
        };
        Returns: undefined;
      };
      email_record_skipped: {
        Args: { p_id: string; p_reason: string };
        Returns: undefined;
      };
      email_recover_stuck: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      email_role_facts: {
        Args: { p_job: string };
        Returns: {
          mainStack: string[];
          roleKind: string;
          seniority: string;
          title: string;
        }[];
      };
      email_same_role: {
        Args: { a_title_key: string; b_title_key: string };
        Returns: boolean;
      };
      email_send_fit: {
        Args: { p_checks: Json; p_reviewed_rule: string };
        Returns: string;
      };
      email_sending_on: { Args: Record<PropertyKey, never>; Returns: boolean };
      email_settle_webhook: { Args: { p_id: string }; Returns: string };
      email_sweep_enqueue: { Args: { p_limit: number }; Returns: number };
      email_sweep_settle: { Args: Record<PropertyKey, never>; Returns: number };
      email_template_field_valid: {
        Args: { p_max: number; p_one_line: boolean; p_text: string };
        Returns: boolean;
      };
      email_template_placeholders: {
        Args: { p_outside_only: boolean; p_text: string };
        Returns: string[];
      };
      email_template_valid: {
        Args: { body: string; subject: string };
        Returns: boolean;
      };
      email_title_key: { Args: { p_title: string }; Returns: string };
      end_expired_sessions: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      group_decision_job: { Args: { p_job_id: string }; Returns: string };
      group_decision_status: {
        Args: { p_job: string; p_user: string };
        Returns: string;
      };
      job_decision_counts: {
        Args: Record<PropertyKey, never>;
        Returns: {
          count: number;
          status: string;
        }[];
      };
      job_decision_list: {
        Args: Record<PropertyKey, never>;
        Returns: {
          applyUrl: string;
          channels: string[];
          closed: boolean;
          companyName: string;
          decidedAt: string;
          hasMatch: boolean;
          jobId: string;
          kind: string;
          location: string;
          note: string;
          postedAt: string;
          postingUrl: string;
          publishedAt: string;
          reason: string;
          status: string;
          title: string;
        }[];
      };
      job_decision_page: {
        Args: {
          p_after_at?: string;
          p_after_job?: string;
          p_limit?: number;
          p_status: string;
        };
        Returns: {
          applyUrl: string;
          channels: string[];
          closed: boolean;
          companyName: string;
          decidedAt: string;
          hasMatch: boolean;
          jobId: string;
          kind: string;
          location: string;
          note: string;
          postedAt: string;
          postingUrl: string;
          publishedAt: string;
          reason: string;
          status: string;
          title: string;
        }[];
      };
      job_in_match_set: {
        Args: {
          j: Omit<
            Database['public']['Tables']['normalized_jobs']['Row'],
            Database['public']['Tables']['normalized_jobs']['ComputedFields']
          >;
        };
        Returns: boolean;
      };
      job_link_group: { Args: { p_job: string }; Returns: string[] };
      job_link_keys: { Args: { p_job: string }; Returns: string[] };
      job_places_key: { Args: { p_places: Json }; Returns: Json };
      job_postings: {
        Args: { p_job_id: string };
        Returns: {
          applyUrl: string;
          channel: string;
          closed: boolean;
          descriptionDiffers: boolean;
          fits: boolean;
          location: string;
          placeDiffers: boolean;
          postedAt: string;
          postingUrl: string;
          rawItemId: string;
          shown: boolean;
          title: string;
          titleDiffers: boolean;
        }[];
      };
      job_switch_first_seen: {
        Args: { p_job: string; p_sources?: string[]; p_switch: string };
        Returns: string;
      };
      link_group_all_blocked: {
        Args: { p_job: string; p_user: string };
        Returns: boolean;
      };
      link_group_has_author: {
        Args: { p_job: string; p_key: string };
        Returns: boolean;
      };
      match_details: {
        Args: {
          p_details?: boolean;
          p_job_id?: string;
          p_job_ids?: string[];
          p_kind?: string;
          p_outcome?: string;
          p_profile_id?: string;
          p_seen_only?: boolean;
          p_since?: string;
        };
        Returns: {
          applyUrl: string;
          channels: string[];
          checks: Json;
          closed: boolean;
          companyName: string;
          companyUrl: string;
          conflicts: Json;
          decidedAt: string;
          decisionStatus: string;
          descriptionText: string;
          extractionId: string;
          facts: Json;
          firstSeenAt: string;
          fitSources: string[];
          jobId: string;
          kind: string;
          lastSeenAt: string;
          location: string;
          matchId: string;
          outcome: string;
          places: Json;
          postedAt: string;
          posterName: string;
          posterProfileUrl: string;
          posterType: string;
          postingUrl: string;
          profileId: string;
          publishedAt: string;
          reviewChoice: string;
          reviewField: string;
          reviewRule: string;
          salaryCurrency: string;
          salaryMax: number;
          salaryMin: number;
          salaryPeriod: string;
          salaryText: string;
          stackMissing: number;
          title: string;
          unverified: boolean;
          viewedAt: string;
        }[];
      };
      match_list_counts: {
        Args: { p_profile_id?: string; p_scope: string; p_source?: string };
        Returns: {
          count24h: number;
          count7d: number;
          list: string;
        }[];
      };
      match_list_filtered: {
        Args: {
          p_list: string;
          p_profile_id: string;
          p_scope: string;
          p_source: string;
        };
        Returns: {
          blockedAddress: boolean;
          channels: string[];
          in24h: boolean;
          jobId: string;
          k1: string;
          k2: string;
          missing: number;
          profileIds: string[];
          rescueOrigin: string;
          tier: number;
          tierReason: string;
        }[];
      };
      match_list_keys: {
        Args: { p_list: string; p_profile_id: string; p_scope: string };
        Returns: {
          channels: string[];
          firstSeenAt: string;
          jobId: string;
          k1: string;
          k2: string;
          lastSeenAt: string;
          missing: number;
          postedAt: string;
          profileIds: string[];
          rescueOrigin: string;
          tier: number;
          tierReason: string;
        }[];
      };
      match_list_page: {
        Args: {
          p_after_job?: string;
          p_after_k1?: string;
          p_after_k2?: string;
          p_after_missing?: number;
          p_after_tier?: number;
          p_limit?: number;
          p_list: string;
          p_profile_id?: string;
          p_scope: string;
          p_sort?: string;
          p_source?: string;
          p_window: string;
        };
        Returns: {
          blockedAddress: boolean;
          jobId: string;
          k1: string;
          k2: string;
          missing: number;
          profileIds: string[];
          rescueOrigin: string;
          tier: number;
          tierReason: string;
        }[];
      };
      match_list_rows: {
        Args: {
          p_lists: string[];
          p_profile_id: string;
          p_scope: string;
          p_source: string;
        };
        Returns: {
          blockedAddress: boolean;
          channels: string[];
          in24h: boolean;
          jobId: string;
          k1: string;
          k2: string;
          list: string;
          missing: number;
          profileIds: string[];
          rescueOrigin: string;
          tier: number;
          tierReason: string;
        }[];
      };
      match_list_sources: {
        Args: { p_list: string; p_profile_id?: string; p_scope: string };
        Returns: {
          source: string;
        }[];
      };
      normalize_email_address: { Args: { p_input: string }; Returns: string };
      post_author_keys: { Args: { p_post_sources: Json }; Returns: string[] };
      post_author_of: { Args: { p_post_sources: Json }; Returns: Json };
      post_details: {
        Args: { p_job_id: string };
        Returns: {
          authorRelation: string;
          covering: Json;
          emailPending: boolean;
          emailReason: string;
          howToApply: Json;
          jobId: string;
          kind: string;
          linked: Json;
          postedAt: string;
          postingUrl: string;
          postJobId: string;
          rescue: Json;
          sources: Json;
          verdict: Json;
        }[];
      };
      post_email_block: {
        Args: { p_job: string; p_user: string };
        Returns: string;
      };
      post_email_pending: {
        Args: { p_job: string; p_user: string };
        Returns: boolean;
      };
      post_junk_list: {
        Args: { p_since: string };
        Returns: {
          authorKey: string;
          authorName: string;
          authorUrl: string;
          confidence: string;
          firstSeenAt: string;
          jobId: string;
          postedAt: string;
          postingUrl: string;
          profileIds: string[];
          reason: string;
          text: string;
          verdict: string;
        }[];
      };
      post_junk_rows: {
        Args: { p_job?: string; p_since: string; p_user: string };
        Returns: {
          authorKey: string;
          authorName: string;
          authorUrl: string;
          confidence: string;
          extractionId: string;
          firstSeenAt: string;
          jobId: string;
          postedAt: string;
          postingUrl: string;
          profileIds: string[];
          reason: string;
          text: string;
          verdict: string;
        }[];
      };
      post_list_extras: {
        Args: { p_job_ids: string[] };
        Returns: {
          applyKinds: string[];
          authorKey: string;
          authorName: string;
          authorUrl: string;
          covering: Json;
          emailPending: boolean;
          emailReason: string;
          handLive: boolean;
          jobId: string;
          rescued: boolean;
        }[];
      };
      post_list_place: {
        Args: { p_job: string; p_rescued: boolean; p_user: string };
        Returns: string;
      };
      post_rescuable: {
        Args: { p_job: string; p_user: string };
        Returns: boolean;
      };
      post_rescue: {
        Args: { p_job_id: string; p_note?: string };
        Returns: string;
      };
      post_rescue_list: {
        Args: Record<PropertyKey, never>;
        Returns: {
          authorName: string;
          companyName: string;
          coveredJobIds: string[];
          decisionStatus: string;
          firstSeenAt: string;
          jobId: string;
          kind: string;
          origin: string;
          postedAt: string;
          postingUrl: string;
          profileIds: string[];
          title: string;
        }[];
      };
      post_rescue_undo: { Args: { p_job_id: string }; Returns: undefined };
      post_role_contact_email: { Args: { p_job: string }; Returns: string };
      post_webhooks_since: {
        Args: Record<PropertyKey, never>;
        Returns: string;
      };
      profile_job_may_act: {
        Args: { p_job: string; p_profile: string; p_sources?: string[] };
        Returns: boolean;
      };
      profile_sees_job: {
        Args: { p_job: string; p_profile: string };
        Returns: boolean;
      };
      replace_profile_skills: {
        Args: { p_profile_id: string; p_skills: Json };
        Returns: undefined;
      };
      request_match: {
        Args: {
          p_force: boolean;
          p_kind: string;
          p_priority: number;
          p_reason: string;
          p_target: string;
        };
        Returns: undefined;
      };
      resume_folder_is_own: { Args: { object_name: string }; Returns: boolean };
      resume_key_is_own: { Args: { object_name: string }; Returns: boolean };
      set_profile_resume: {
        Args: {
          filename: string;
          key: string;
          profile_id: string;
          sha256: string;
        };
        Returns: string;
      };
      webhook_delete: { Args: Record<PropertyKey, never>; Returns: undefined };
      webhook_enqueue_match: {
        Args: { p_match_id: string; p_trigger: string };
        Returns: string;
      };
      webhook_rotate_secret: {
        Args: Record<PropertyKey, never>;
        Returns: undefined;
      };
      webhook_save: { Args: { p_url: string }; Returns: undefined };
      webhook_send_test: { Args: Record<PropertyKey, never>; Returns: string };
      webhook_set_enabled: { Args: { p_enabled: boolean }; Returns: undefined };
      webhook_url_ok: { Args: { p_url: string }; Returns: boolean };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>;

type DefaultSchema = DatabaseWithoutInternals[Extract<
  keyof Database,
  'public'
>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] &
        DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] &
        DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema['Tables']
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema['Tables']
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema['Enums']
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema['CompositeTypes']
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {},
  },
} as const;
