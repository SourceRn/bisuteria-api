// Los calculos de dinero se hacen en centavos enteros para evitar errores de redondeo
export const aCentavos = (n) => Math.round(Number(n) * 100);
export const deCentavos = (c) => Math.round(c) / 100;
export const formatoMoneda = (n) => `$${Number(n).toFixed(2)}`;