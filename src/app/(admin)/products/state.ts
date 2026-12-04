export type ManifestState = {
  errors?: string[];
  preview?: {
    slug: string;
    name: string;
    version: string;
    sha256: string;
    expectedVersion: string;
    features: number;
    components: string[];
    changes: string[];
  };
};
