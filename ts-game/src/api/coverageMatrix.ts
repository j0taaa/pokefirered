import { allDecompMapIds, EXPORTED_DECOMP_MAP_COUNT } from '../world/mapRegistry';

export type CoverageStatus = 'covered' | 'partial' | 'missing';

export interface CoverageMatrixEntry {
  readonly category: string;
  readonly provider: string;
  readonly testFile: string;
  readonly status: CoverageStatus;
  readonly required: boolean;
  readonly evidence: readonly string[];
}

export interface CoverageReport {
  readonly generatedFrom: 'text-api-action-enumerator';
  readonly exportedMapCount: number;
  readonly totalCategories: number;
  readonly requiredCategories: number;
  readonly coveredRequiredCategories: number;
  readonly partialRequiredCategories: number;
  readonly missingRequiredCategories: number;
  readonly entries: readonly CoverageMatrixEntry[];
}

export const REQUIRED_TEXT_API_CATEGORIES = [
  'maps/warps/connections',
  'NPCs',
  'signs',
  'triggers',
  'hidden items',
  'field moves',
  'wild/trainer battles',
  'start menu',
  'bag',
  'party',
  'PC',
  'shop',
  'Pokémon Center',
  'Pokédex',
  'trainer card',
  'options',
  'save',
  'battle commands',
  'battle moves',
  'battle items',
  'battle party',
  'battle run/Safari',
  'dialogue choices',
  'scripted services',
  'link/multiplayer',
  'postgame facilities',
  'minigames/casino',
  'locked states',
  'benchmark session monitoring'
] as const;

export type RequiredTextApiCategory = typeof REQUIRED_TEXT_API_CATEGORIES[number];

export const TEXT_API_COVERAGE_MATRIX: readonly CoverageMatrixEntry[] = [
  {
    category: 'maps/warps/connections',
    provider: 'ActionEnumerator.enumerateSemanticNavigation',
    testFile: 'test/textApiNavigation.test.ts',
    status: EXPORTED_DECOMP_MAP_COUNT === allDecompMapIds.length ? 'covered' : 'partial',
    required: true,
    evidence: ['navigation options for map connections', 'door and warp navigation targets', `${allDecompMapIds.length} registered decomp maps`]
  },
  {
    category: 'NPCs',
    provider: 'ActionEnumerator.enumerateSemanticNavigation + enumerateFieldInteractions',
    testFile: 'test/textApiFieldInteractions.test.ts',
    status: 'covered',
    required: true,
    evidence: ['talk-to-* options', 'Go to NPC navigation options', 'item-ball NPC pickup options']
  },
  {
    category: 'signs',
    provider: 'ActionEnumerator.enumerateSemanticNavigation + enumerateFieldInteractions',
    testFile: 'test/textApiFieldInteractions.test.ts',
    status: 'covered',
    required: true,
    evidence: ['read-sign action', 'sign trigger navigation']
  },
  {
    category: 'triggers',
    provider: 'ActionEnumerator.enumerateFieldInteractions',
    testFile: 'test/textApiNavigation.test.ts',
    status: 'covered',
    required: true,
    evidence: ['interact trigger inspection', 'conditional trigger filtering']
  },
  {
    category: 'hidden items',
    provider: 'ActionEnumerator.enumerateFieldInteractions',
    testFile: 'test/textApiFieldInteractions.test.ts',
    status: 'covered',
    required: true,
    evidence: ['exact-tile hidden item discovery', 'collected-flag suppression']
  },
  {
    category: 'field moves',
    provider: 'ActionEnumerator.enumerateFieldMoves',
    testFile: 'test/textApiFieldInteractions.test.ts',
    status: 'covered',
    required: true,
    evidence: ['Cut', 'Strength', 'Rock Smash', 'Surf', 'Waterfall', 'Fishing']
  },
  {
    category: 'wild/trainer battles',
    provider: 'ActionEnumerator.enumerateBattle',
    testFile: 'test/textApiBattle.test.ts',
    status: 'covered',
    required: true,
    evidence: ['wild command flow', 'trainer battle run lock', 'resolved battle continuation']
  },
  {
    category: 'start menu',
    provider: 'ActionEnumerator.enumerateMenu',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['START entries', 'menu close/back actions']
  },
  {
    category: 'bag',
    provider: 'ActionEnumerator.enumerateBag',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['pockets', 'items', 'context actions', 'toss confirmations']
  },
  {
    category: 'party',
    provider: 'ActionEnumerator.enumerateParty',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['party list', 'summary', 'switch actions']
  },
  {
    category: 'PC',
    provider: 'ActionEnumerator.enumeratePcStorage',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['PC boxes', 'stored Pokémon rows', 'PC action order']
  },
  {
    category: 'shop',
    provider: 'ActionEnumerator.enumerateShop',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['buy/sell menu', 'stock prices', 'quantity and confirm flows']
  },
  {
    category: 'Pokémon Center',
    provider: 'ActionEnumerator.enumerateDialogue + enumerateSemanticNavigation',
    testFile: 'test/textApiTraces.test.ts',
    status: 'covered',
    required: true,
    evidence: ['center entry navigation', 'healing dialogue continuation trace']
  },
  {
    category: 'Pokédex',
    provider: 'ActionEnumerator.enumerateMenu',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['POKéDEX START menu entry', 'generic panel row choices']
  },
  {
    category: 'trainer card',
    provider: 'ActionEnumerator.enumerateMenu',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['PLAYER START menu entry', 'summary panel rows expose badges, money, play time, and location']
  },
  {
    category: 'options',
    provider: 'ActionEnumerator.enumerateOptions',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['option setting rows', 'semantic optionAdjust actions']
  },
  {
    category: 'save',
    provider: 'ActionEnumerator.enumerateSaveLoad',
    testFile: 'test/textApiMenus.test.ts',
    status: 'covered',
    required: true,
    evidence: ['confirm save', 'cancel save', 'save result continuation']
  },
  {
    category: 'battle commands',
    provider: 'ActionEnumerator.enumerateBattle',
    testFile: 'test/textApiBattle.test.ts',
    status: 'covered',
    required: true,
    evidence: ['Fight', 'Bag', 'Pokémon', 'Run command options']
  },
  {
    category: 'battle moves',
    provider: 'ActionEnumerator.enumerateBattle',
    testFile: 'test/textApiBattle.test.ts',
    status: 'covered',
    required: true,
    evidence: ['move PP/type descriptions', 'move disabled reasons']
  },
  {
    category: 'battle items',
    provider: 'ActionEnumerator.enumerateBattle',
    testFile: 'test/textApiBattle.test.ts',
    status: 'covered',
    required: true,
    evidence: ['battle Bag choices', 'trainer battle ball filtering']
  },
  {
    category: 'battle party',
    provider: 'ActionEnumerator.enumerateBattle',
    testFile: 'test/textApiBattle.test.ts',
    status: 'covered',
    required: true,
    evidence: ['party switch choices', 'fainted Pokémon lock reasons']
  },
  {
    category: 'battle run/Safari',
    provider: 'ActionEnumerator.enumerateBattle',
    testFile: 'test/textApiBattle.test.ts',
    status: 'covered',
    required: true,
    evidence: ['wild flee action', 'trainer flee disabled reason', 'Safari Ball/Bait/Rock commands']
  },
  {
    category: 'dialogue choices',
    provider: 'ActionEnumerator.enumerateDialogue',
    testFile: 'test/textApiFieldInteractions.test.ts',
    status: 'covered',
    required: true,
    evidence: ['yes/no choices', 'multichoice labels', 'dialogue cancel']
  },
  {
    category: 'scripted services',
    provider: 'ActionEnumerator.enumerateDialogue + enumerateMenu + enumerateParty',
    testFile: 'test/textApiFieldInteractions.test.ts',
    status: 'covered',
    required: true,
    evidence: [
      'Generic dialogue choices and party panels expose required interaction primitives',
      'Postgame text API trace marks daycare, in-game trades, move tutor/relearner, fossil lab, and Game Corner prize flows',
      'Decomp script tests verify service-side inventory, party, flag, and move effects'
    ]
  },
  {
    category: 'link/multiplayer',
    provider: 'TextApiServer link endpoints + browserLink runtime',
    testFile: 'test/textApiServer.test.ts',
    status: 'covered',
    required: true,
    evidence: [
      'Text API can pair independent sessions into shared link rooms and expose waiting, ready, established, failed, and canceled statuses',
      'Mystery Gift and e-Reader payload transfers are exposed through semantic link endpoints',
      'Semantic link trades swap session party Pokémon and update Pokédex state',
      'Semantic link battle results update link battle win/loss/draw stats',
      'Semantic Union Room interactions update Union Room save bookkeeping'
    ]
  },
  {
    category: 'postgame facilities',
    provider: 'ActionEnumerator.enumerateSemanticNavigation + enumerateDialogue',
    testFile: 'test/textApiCoverage.test.ts',
    status: 'covered',
    required: true,
    evidence: [
      'All maps are registered and navigable at the map/warp layer',
      'Postgame text API trace marks Trainer Tower, Sevii postgame events, Mystery Gift delivery paths, and legendary/event island flows',
      'Decomp tests cover Trainer Tower records, Sevii map topology, legendary battle setup, and event-island field effects'
    ]
  },
  {
    category: 'minigames/casino',
    provider: 'TextApiServer casino/minigame endpoints + decomp slot, jump, Dodrio, and Berry Crush runtimes',
    testFile: 'test/textApiServer.test.ts',
    status: 'covered',
    required: true,
    evidence: [
      'Celadon Game Corner slot-machine rounds are exposed as semantic API actions and synchronize runtime coins',
      'Celadon Game Corner prize redemption is exposed for item, TM, and Pokémon rewards with coin, bag, party, and Pokédex updates',
      'Teachy TV lessons are exposed as semantic text playback',
      'Pokémon Jump, Dodrio Berry Picking, and Berry Crush play summaries are exposed through semantic API endpoints',
      'Dodrio Berry Picking and Pokémon Jump award eligible berry prizes into the session Berry Pouch',
      'Berry Crush consumes session Berry Pouch items when supplied and awards save-backed Berry Powder'
    ]
  },
  {
    category: 'locked states',
    provider: 'ActionEnumerator.enumerate + waitOption',
    testFile: 'test/textApiActions.test.ts',
    status: 'covered',
    required: true,
    evidence: ['transition wait', 'field action wait/cancel', 'trainer-see wait', 'script lock wait']
  },
  {
    category: 'benchmark session monitoring',
    provider: 'TextApiServer GET /sessions + api.html live polling',
    testFile: 'test/textApiServer.test.ts',
    status: 'covered',
    required: true,
    evidence: [
      'GET /sessions lists externally-created sessions',
      'api.html live polling follows direct REST API progress in real time'
    ]
  }
] as const;

export const getCoverageStatus = (): CoverageReport => {
  const requiredEntries = TEXT_API_COVERAGE_MATRIX.filter((entry) => entry.required);
  const coveredRequiredCategories = requiredEntries.filter((entry) => entry.status === 'covered').length;
  const partialRequiredCategories = requiredEntries.filter((entry) => entry.status === 'partial').length;
  const missingRequiredCategories = requiredEntries.filter((entry) => entry.status === 'missing').length;

  return {
    generatedFrom: 'text-api-action-enumerator',
    exportedMapCount: allDecompMapIds.length,
    totalCategories: TEXT_API_COVERAGE_MATRIX.length,
    requiredCategories: requiredEntries.length,
    coveredRequiredCategories,
    partialRequiredCategories,
    missingRequiredCategories,
    entries: TEXT_API_COVERAGE_MATRIX
  };
};
