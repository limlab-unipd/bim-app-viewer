import * as WEBIFC from "web-ifc";

const classNamesByCode = new Map<number, string>();
const codesByClassName = new Map<string, number>();
for (const [name, value] of Object.entries(WEBIFC)) {
    if (typeof value !== 'number') continue;
    codesByClassName.set(name, value);
    if (!classNamesByCode.has(value)) {
        classNamesByCode.set(value, name);
    }
}

/**
 * Returns the names of the IFC classes corresponding to the provided numeric codes.
 *
 * @param codes - Array of IFC numeric codes
 * @returns Array of corresponding IFC class names
 */
export function getIFCClassNamesFromCodes(codes: number[]): string[] {
    return codes.map(code => classNamesByCode.get(code) ?? `UNKNOWN_TYPE_${code}`);
}

/**
 * Returns the numeric IFC codes corresponding to the provided class names.
 *
 * @param classNames - Array of IFC class names
 * @returns Array of corresponding IFC numeric codes
 */
export function getIFCCodesFromClassNames(classNames: string[]): number[] {
    return classNames.map(name => codesByClassName.get(name) ?? -1);
}
