// Positive binary32 alpha below one. The 31-step search and the final
// halfway test share one copy of the 128-bit fifth power in FXC. u(63).w
// is 19. The interval starts below 2^30, so step 32 always covers rounding.
var lo=0u;
var hi=0x3f800000u;
for(var i=0u;i<u32(u(63).w)+13u;i++){
 let rounding=hi-lo<=1u;
 let mid=lo+(hi-lo)/2u;
 let e=(mid>>23u)&255u;
 let m=(mid&0x7fffffu)|select(0u,0x800000u,e!=0u);
 let cmp=matPowerCompare(select(m,2u*m+1u,rounding),i32(max(e,1u))-select(150,151,rounding),a);
 if(rounding){
  return bitcast<f32>(lo+select(0u,1u,cmp<0||(cmp==0&&(lo&1u)!=0u)));
 }
 if(cmp<=0){lo=mid;}else{hi=mid;}
}
return bitcast<f32>(lo);
