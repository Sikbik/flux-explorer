/** How the resting planet sits in its canvas. The 3D engine and the still picture share it. */

const RAD = Math.PI / 180;

/** The angle that the canvas covers from top to bottom, in degrees. */
export const FOV = 27;
/** The largest part of a side that insets may take together; beyond it they shrink. */
export const MOST_INSET = 0.55;
/** Share of the canvas (its shorter side) the planet's disc fills at zoom 1. */
export const FILL = 0.745;
/** The place in the middle. */
export const REST_LAT = 26;
export const REST_LON = 14;
/** The tilt of the planet's axis on screen. */
export const AXIS_TILT = 9 * RAD;
