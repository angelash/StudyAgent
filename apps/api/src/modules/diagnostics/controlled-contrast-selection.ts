import { createHash } from 'node:crypto';
import { independentFamilyKey,FAMILY_IDENTITY_VERSION } from './family-identity';
import { controlledProtocolFingerprint,assertControlledContrastProtocol,controlledCauseSchema,type ControlledContrastProtocol,type ControlledContrastPacket } from './controlled-contrast-protocol';
import { retentionDigest } from './retention-anchor';
import { contrastPacketSchema } from './controlled-contrast-protocol';
import { z } from 'zod';

export type ControlledContrastBlueprint={protocol:'controlled-cause-blueprint-v1';studentId:string;subject:ControlledContrastProtocol['subject'];cause:ControlledContrastProtocol['cause'];atomId:string;definitionFingerprint:string;sourceProtocolId:string;sourceProtocolRevision:number;sourceProtocolFingerprint:string;familyIdentityVersion:string;seed:string;requiredIndependentUnits:number;availableIndependentUnits:number;fullyCovered:boolean;expectedSeconds:number;units:Array<{unitId:string;family:string;order:Array<{condition:'control'|'challenge';packet:ControlledContrastPacket}>}>;gaps:string[];fingerprint:string};
const id=z.string().min(1).max(180),hash=z.string().regex(/^[a-f0-9]{64}$/);
const blueprintSchema=z.object({protocol:z.literal('controlled-cause-blueprint-v1'),studentId:id,subject:z.enum(['math','chinese','english','chemistry']),cause:controlledCauseSchema,atomId:id,definitionFingerprint:hash,sourceProtocolId:id,sourceProtocolRevision:z.number().int().positive(),sourceProtocolFingerprint:hash,familyIdentityVersion:z.literal(FAMILY_IDENTITY_VERSION),seed:id,requiredIndependentUnits:z.number().int().min(2).max(20),availableIndependentUnits:z.number().int().min(0).max(20),fullyCovered:z.boolean(),expectedSeconds:z.number().int().min(0),units:z.array(z.object({unitId:id,family:id,order:z.array(z.object({condition:z.enum(['control','challenge']),packet:contrastPacketSchema}).strict()).length(2)}).strict()).max(20),gaps:z.array(z.string()).max(20),fingerprint:hash}).strict();
export function assertControlledContrastBlueprint(value:unknown):ControlledContrastBlueprint{
 try{const blueprint=blueprintSchema.parse(value),{fingerprint,...body}=blueprint,units=new Set<string>(),families=new Set<string>(),questions=new Set<string>(),items=new Set<string>();if(retentionDigest(blueprint)!==retentionDigest(value)||fingerprint!==retentionDigest(body)||blueprint.availableIndependentUnits<blueprint.units.length||blueprint.fullyCovered!==(blueprint.units.length>=blueprint.requiredIndependentUnits)||blueprint.expectedSeconds!==blueprint.units.reduce((sum,unit)=>sum+unit.order.reduce((sum,row)=>sum+row.packet.expectedSeconds,0),0))throw Error();for(const unit of blueprint.units){const family=independentFamilyKey({atomId:blueprint.atomId,family:unit.family});if(units.has(unit.unitId)||families.has(family)||new Set(unit.order.map(row=>row.condition)).size!==2)throw Error();units.add(unit.unitId);families.add(family);for(const{packet}of unit.order){if(packet.atomId!==blueprint.atomId||packet.definitionFingerprint!==blueprint.definitionFingerprint||independentFamilyKey(packet)!==family||questions.has(packet.questionId)||items.has(packet.itemId))throw Error();questions.add(packet.questionId);items.add(packet.itemId);}}return blueprint;}catch(error){throw Error('controlled_contrast_blueprint_integrity_failed',{cause:error});}
}
/** Whole pairs are selected. One exposed arm excludes its original entire unit. */
export function selectControlledContrasts(input: {
  protocol: ControlledContrastProtocol; studentId: string; seed: string; requiredIndependentUnits: number; itemLimit: number; secondsLimit: number;
  seenQuestionIds: ReadonlySet<string>; seenFamilyKeys: ReadonlySet<string>; packetAvailable: (packet: ControlledContrastPacket) => boolean;
  contentKeys?: ReadonlyMap<string, string>;
}): ControlledContrastBlueprint {
 const protocol=assertControlledContrastProtocol(input.protocol,()=>true);if(!input.studentId||!input.seed||!Number.isSafeInteger(input.requiredIndependentUnits)||input.requiredIndependentUnits<2||input.requiredIndependentUnits>20||!Number.isSafeInteger(input.itemLimit)||input.itemLimit<0||!Number.isFinite(input.secondsLimit)||input.secondsLimit<0)throw Error('invalid_controlled_contrast_selection');
 const sourceProtocolFingerprint=controlledProtocolFingerprint(protocol),rank=(id:string)=>createHash('sha256').update(JSON.stringify([input.seed,sourceProtocolFingerprint,id])).digest('hex');
 const seenFamilies = new Set<string>(), usedContent = new Set<string>();
 const eligible = protocol.units.filter(unit => {
   const key = independentFamilyKey({ atomId: protocol.atomId, family: unit.family });
   if (seenFamilies.has(key)) return false;
   seenFamilies.add(key);
   return !input.seenFamilyKeys.has(key) && [unit.control, unit.challenge].every(packet => !input.seenQuestionIds.has(packet.questionId) && input.packetAvailable(packet));
 }).sort((a,b) => rank(a.id).localeCompare(rank(b.id))).filter(unit => {
   // Never split a pair. Only current selection supplies the derived identities.
   if (!input.contentKeys) return true;
   const [a, b] = [unit.control, unit.challenge].map(packet => input.contentKeys!.get(packet.questionId) ?? 'id:' + packet.questionId);
   if (a === b || usedContent.has(a) || usedContent.has(b)) return false;
   usedContent.add(a); usedContent.add(b);
   return true;
 });
 const units:ControlledContrastBlueprint['units']=[];let expectedSeconds=0;
 const firstControl=parseInt(rank('arm-order').slice(0,2),16)%2===0;
 for(const unit of eligible){if(units.length>=input.requiredIndependentUnits)break;const seconds=unit.control.expectedSeconds+unit.challenge.expectedSeconds;if((units.length+1)*2>input.itemLimit||expectedSeconds+seconds>input.secondsLimit)continue;const control={condition:'control' as const,packet:structuredClone(unit.control)},challenge={condition:'challenge' as const,packet:structuredClone(unit.challenge)},controlFirst=(units.length%2===0)===firstControl;units.push({unitId:unit.id,family:unit.family,order:controlFirst?[control,challenge]:[challenge,control]});expectedSeconds+=seconds;}
 const fullyCovered=units.length>=input.requiredIndependentUnits,gaps:string[]=[];if(eligible.length<input.requiredIndependentUnits)gaps.push('审核有效且未曝光的独立成对单元不足。');if(!fullyCovered&&eligible.length>=input.requiredIndependentUnits)gaps.push('题量或时间预算不足以安排全部成对单元；不能从一侧补造完整对照。');
 const result={protocol:'controlled-cause-blueprint-v1' as const,studentId:input.studentId,subject:protocol.subject,cause:protocol.cause,atomId:protocol.atomId,definitionFingerprint:protocol.definitionFingerprint,sourceProtocolId:protocol.id,sourceProtocolRevision:protocol.revision,sourceProtocolFingerprint,familyIdentityVersion:FAMILY_IDENTITY_VERSION,seed:input.seed,requiredIndependentUnits:input.requiredIndependentUnits,availableIndependentUnits:eligible.length,fullyCovered,expectedSeconds,units,gaps};return{...result,fingerprint:retentionDigest(result)};
}
