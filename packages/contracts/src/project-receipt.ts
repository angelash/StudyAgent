/** Display-only suffixes of the native desktop session and turn. Not usable as portal targets. */
export type ProjectReceipt = {
  sessionRef: string;
  turnRef: string;
  requestedModelId: string | null;
  /** Null if this exact turn could not be verified against desktop runtime metadata. */
  runtimeModelId: string | null;
};

export type DesktopProjectView = {
  /** Only set when the original request explicitly selected a desktop model. */
  desktopModelId?: string;
  /** For a multi-step course, this describes the last confirmed desktop reply only. */
  projectReceipt?: ProjectReceipt;
};
