import * as WEBIFC from "web-ifc";

const classNamesByCode = new Map<number, string>();
for (const [name, value] of Object.entries(WEBIFC)) {
    if (typeof value === 'number' && !classNamesByCode.has(value)) {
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
    return classNames.map(name => {
        const code = (WEBIFC as any)[name];
        return code !== undefined ? code : -1; // use -1 if class name is not found
    });
}
