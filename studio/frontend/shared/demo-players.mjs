// The two five-player squads from the Fluent Open promo share stable observer slots.
export const demoPlayers = [
  'rook', 'ark', 'Mico', 'rainy', 'Zed',
  'sayo', 'echo', 'zen', 'Coco', 'Kai',
].map((name, index) => ({
  id: `demo-${index}`,
  name,
  avatar: `/assets/demo-players/${name.toLowerCase()}.svg`,
}));

// Keep demo identities out of the operator's saved match and linked team library.
export function demoTeams(teams) {
  return {
    A: { ...teams.A, name: 'AZURE', short: 'AZR', logo: '/assets/demo-teams/azure.svg', roster: [], poolId: '' },
    B: { ...teams.B, name: 'VERTEX', short: 'VTX', logo: '/assets/demo-teams/vertex.svg', roster: [], poolId: '' },
  };
}
