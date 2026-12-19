// Only published scene tables have stable keys. Count them by table identity
// just like immutable document snapshots. Packet admission still enumerates
// the received table directly before trusting any render plan.
export { documentNodeCount as sceneNodeCount } from '../../document-node-count'
