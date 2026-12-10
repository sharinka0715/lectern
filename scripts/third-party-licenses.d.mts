export interface ThirdPartyPackage { name: string; version: string; license?: string; text: string }
export function packageDirectories(moduleIds: Iterable<string>): string[];
export function thirdPartyLicenses(moduleIds: Iterable<string>): ThirdPartyPackage[];
export function thirdPartyNotice(moduleIds: Iterable<string>, part: string): string;
