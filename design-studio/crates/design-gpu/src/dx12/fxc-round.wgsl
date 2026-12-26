// FXC inlines the control flow of every binary32 operation. Keep the same
// guard/round/sticky bits with bounded shifts and unsigned selects instead.
fn fxcJam(value:u32,shift:u32)->u32 {
 let n=min(shift,31u);
 // For shift >= 32 the top bit itself is sticky at position zero.
 return (value>>n)|select(0u,1u,(value&((1u<<n)-1u))!=0u);
}
fn fxcPack(sign:u32,sig:u32,power:i32)->f32 {
 // sig has at most 27 bits. Adding 3 plus the retained LSB rounds
 // tails 5..7 up, tail 4 up only for odd significands. The hidden
 // bit and a possible rounding carry flow directly into the exponent.
 let m=(sig+3u+((sig>>3u)&1u))>>3u;
 let scale=select(0u,u32(power-1)<<23u,m>=0x800000u);
 return bitcast<f32>(sign|min(scale+m,0x7f800000u));
}
fn addRN(a:f32,b:f32)->f32 {
 let x=bitcast<u32>(a);let y=bitcast<u32>(b);
 let swap=(x&0x7fffffffu)<(y&0x7fffffffu);
 let aa=select(x,y,swap);let bb=select(y,x,swap);
 let ae=(aa>>23u)&255u;let be=(bb>>23u)&255u;
 let exponent=max(ae,1u);
 let ma=((aa&0x7fffffu)|select(0u,0x800000u,ae!=0u))<<3u;
 let mb=fxcJam(((bb&0x7fffffu)|select(0u,0x800000u,be!=0u))<<3u,exponent-max(be,1u));
 let opposite=((x^y)&0x80000000u)!=0u;
 let sum=select(ma+mb,ma-mb,opposite);
 let carry=sum>>27u;
 let sig=(sum>>carry)|(sum&1u);
 let shift=min(26u-highestBit(sig),exponent-1u);
 let sign=select(aa&0x80000000u,0u,opposite&&sum==0u);
 let rounded=fxcPack(sign,sig<<shift,i32(exponent+carry-shift));
 return select(rounded,a+b,ae==255u);
}
fn mulRN(a:f32,b:f32)->f32 {
 let aa=bitcast<u32>(a);let bb=bitcast<u32>(b);let sign=(aa^bb)&0x80000000u;
 let ae=(aa>>23u)&255u;let be=(bb>>23u)&255u;
 let ma=(aa&0x7fffffu)|select(0u,0x800000u,ae!=0u);
 let mb=(bb&0x7fffffu)|select(0u,0x800000u,be!=0u);
 // For normals both shifts are zero. A zero product keeps its sign.
 let sa=23u-highestBit(ma);let sb=23u-highestBit(mb);
 let product=wideMultiply(ma<<sa,mb<<sb);
 let carry=product.y>>15u;let shift=20u+carry;
 let sig=fxcJam(product.x,shift)|(product.y<<(32u-shift));
 let power=i32(max(ae,1u)+max(be,1u)+carry)-127-i32(sa+sb);
 let rounded=fxcPack(sign,fxcJam(sig,u32(max(1-power,0))),max(power,1));
 return select(rounded,a*b,ae==255u||be==255u);
}
