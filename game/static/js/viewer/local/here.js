/* The walls of the room the player is standing in: the brightest green on
   the map, near white, while all is quiet; red once a fight has started
   there. Shared by both local maps
   (floorplan.scene.js and rooms.scene.js) so a place reads the same either
   way. A fight is always in the player's room -- the combat state names who
   is in it, not where -- so "is there a fight" is all either map needs, plus
   which room the player is in when it is said: a move that walks into a
   fight changes both at once, and the map still showing the room left must
   not turn that one red while the new room is waiting to be drawn. */
export const HERE_COLOR = 0xe2fff0;
export const FIGHT_COLOR = 0xff3b30;

export function hereColor(fighting) {
  return fighting ? FIGHT_COLOR : HERE_COLOR;
}
