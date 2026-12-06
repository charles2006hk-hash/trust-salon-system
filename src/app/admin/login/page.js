"use client";

import { useState, useEffect, useRef } from 'react';
import { signInWithEmailAndPassword, onAuthStateChanged, updatePassword } from 'firebase/auth'; 
import { doc, getDoc, updateDoc } from 'firebase/firestore'; 
import { auth, db } from '@/lib/firebase';
import { useRouter } from 'next/navigation';
import { toast, Toaster } from 'react-hot-toast';
import Link from 'next/link';

const STAFF_ROLES = ['admin', 'manager', 'staff', 'reception'];
const MASTER_EMAIL = "trustsalon.taipo@gmail.com";

export default function AdminLoginPage() {
  const router = useRouter();
  // 鎖定手動登入與改密流程，防止 onAuthStateChanged 中途搶先觸發跳轉
  const isSubmittingRef = useRef(false);

  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [pageChecking, setPageChecking] = useState(true);

  // 密碼顯示切換狀態
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // 首次登入強制改密碼狀態
  const [isForcingChange, setIsForcingChange] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pendingUserCredential, setPendingUserCredential] = useState(null);

  // 正規化員工電話：自動剝除誤填或瀏覽器自動帶入的 852 / +852 國碼前綴
  const normalizeStaffPhone = (rawInput) => {
    let digits = String(rawInput || '').replace(/[^0-9]/g, '');
    if (digits.startsWith('852') && digits.length > 8) {
      digits = digits.slice(3);
    }
    return digits;
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (isSubmittingRef.current) return;

      if (user) {
        try {
          const docSnap = await getDoc(doc(db, 'users', user.uid));
          
          if (docSnap.exists()) {
            const userData = docSnap.data();

            // 1. 優先檢查角色：若一般會員誤入員工通道，直接導回客端 Dashboard，絕不觸發員工改密視窗
            if (!STAFF_ROLES.includes(userData.role)) {
              router.replace('/dashboard');
              return;
            }

            // 2. 資安攔截：若該員工已被停權 (suspended)，強制登出並阻斷存取
            if (userData.status === 'suspended') {
              await auth.signOut();
              toast.error("⛔ 您的員工帳號已被停用，請聯繫管理員");
              setPageChecking(false);
              return;
            }
            
            // 3. 首次登入攔截：開啟改密視窗並中斷自動跳轉
            if (userData.isFirstLogin === true) {
              setPendingUserCredential({ user });
              setIsForcingChange(true);
              setPageChecking(false);
              return; 
            }
            
            router.replace('/admin'); 
            return;
          }
        } catch (e) {
          console.error("狀態檢查失敗:", e);
        }
      }
      setPageChecking(false);
    });
    return () => unsubscribe();
  }, [router]);

  const handleLogin = async (e) => {
    e.preventDefault();
    const cleanPhone = normalizeStaffPhone(phone);
    const cleanPassword = password.trim();

    if (!cleanPhone || cleanPhone.length < 8) {
      return toast.error("請輸入有效的員工電話號碼（8 位數）");
    }
    if (!cleanPassword) {
      return toast.error("請輸入登入密碼");
    }

    setLoading(true);
    isSubmittingRef.current = true;
    const toastId = toast.loading("正在驗證安全憑證...");

    try {
      // 支援標準員工電話映射信箱；若輸入值本身含 @ 則相容母信箱直接登入
      const loginEmail = phone.includes('@') 
        ? phone.trim() 
        : MASTER_EMAIL.replace('@', `+${cleanPhone}@`);

      const userCredential = await signInWithEmailAndPassword(auth, loginEmail, cleanPassword);
      const docSnap = await getDoc(doc(db, 'users', userCredential.user.uid));

      if (!docSnap.exists()) {
        await auth.signOut();
        toast.error("找不到對應的員工檔案，請聯繫老闆開通權限", { id: toastId });
        return;
      }

      const userData = docSnap.data();
      
      // 阻擋非內部員工角色
      if (!STAFF_ROLES.includes(userData.role)) {
        await auth.signOut();
        toast.error("⛔ 權限不足：此入口僅限內部員工使用", { id: toastId });
        return;
      }

      // 阻擋已離職/停權員工
      if (userData.status === 'suspended') {
        await auth.signOut();
        toast.error("⛔ 此員工帳號已被停權，無法登入系統", { id: toastId });
        return;
      }
      
      // 首次登入強制改密引導
      if (userData.isFirstLogin === true) {
        setPendingUserCredential(userCredential);
        setIsForcingChange(true);
        toast.dismiss(toastId);
        return;
      }

      toast.success("驗證成功！正在啟動系統...", { id: toastId });
      router.push('/admin'); 
    } catch (error) {
      console.error(error);
      if (error.code === 'auth/too-many-requests') {
        toast.error("嘗試次數過多，帳號暫時鎖定，請稍後再試", { id: toastId });
      } else {
        toast.error("登入失敗：電話號碼或密碼錯誤", { id: toastId });
      }
    } finally {
      isSubmittingRef.current = false;
      setLoading(false);
    }
  };

  const handleForceChangeSubmit = async (e) => {
    e.preventDefault();
    const cleanNewPassword = newPassword.trim();
    const cleanConfirmPassword = confirmPassword.trim();

    if (cleanNewPassword.length < 6) return toast.error('新密碼長度必須至少為 6 個字元');
    if (password && cleanNewPassword === password.trim()) return toast.error('新密碼不能與初始密碼相同');
    if (cleanNewPassword !== cleanConfirmPassword) return toast.error('兩次輸入的新密碼不一致');

    setLoading(true);
    isSubmittingRef.current = true;
    const toastId = toast.loading("正在安全加密並更新您的個人密碼...");

    try {
      const currentUser = pendingUserCredential?.user || auth.currentUser;
      if (!currentUser) throw new Error("遺失登入狀態");

      await updatePassword(currentUser, cleanNewPassword);
      
      await updateDoc(doc(db, "users", currentUser.uid), {
        isFirstLogin: false,
        updatedAt: new Date().toISOString()
      });

      toast.success('🔒 密碼更新成功！已為您開通後台權限。', { id: toastId });
      router.push('/admin');
    } catch (err) {
      console.error(err);
      if (err.code === 'auth/requires-recent-login') {
        toast.error('【安全防護】登入憑證已逾時！請重新登入後再修改密碼。', { id: toastId, duration: 6000 });
        await auth.signOut();
        setIsForcingChange(false);
        setPassword(''); 
      } else {
        toast.error('密碼更新失敗，請重新嘗試或聯繫系統管理員。', { id: toastId });
      }
    } finally {
      isSubmittingRef.current = false;
      setLoading(false);
    }
  };

  const handleSkipChange = async () => {
    setLoading(true);
    isSubmittingRef.current = true;
    const toastId = toast.loading("正在加載系統資料...");
    try {
      const currentUser = pendingUserCredential?.user || auth.currentUser;
      if (currentUser) {
        await updateDoc(doc(db, "users", currentUser.uid), {
          isFirstLogin: false,
          updatedAt: new Date().toISOString()
        });
      }
      toast.success('已為您登入系統。', { id: toastId });
      router.push('/admin');
    } catch (err) {
      console.error(err);
      router.push('/admin');
    } finally {
      isSubmittingRef.current = false;
      setLoading(false);
    }
  };

  // 安全重置按鈕：讓憑證逾時的員工能登出重登
  const handleReLogin = async () => {
    await auth.signOut();
    setIsForcingChange(false);
    setPendingUserCredential(null);
    setPassword('');
    setNewPassword('');
    setConfirmPassword('');
    toast.success("已重置安全狀態，請重新輸入密碼登入");
  };

  if (pageChecking) return <div className="min-h-screen flex items-center justify-center bg-[#080808] text-[#D4AF37] tracking-widest text-xs uppercase">Initializing OS...</div>;

  return (
    <div className="bg-[#080808] min-h-screen flex items-center justify-center p-6 font-sans selection:bg-[#D4AF37] selection:text-black relative overflow-hidden">
      <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css" />
      <Toaster position="top-right" />
      
      <div className="absolute top-[-10%] left-[-10%] w-96 h-96 bg-[#D4AF37] opacity-5 rounded-full blur-[100px] pointer-events-none"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-96 h-96 bg-white opacity-5 rounded-full blur-[100px] pointer-events-none"></div>

      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-10 flex flex-col items-center animate-fade-in-up">
           <h1 className="text-4xl font-black tracking-widest text-white italic mb-2">TRUST<span className="text-[#D4AF37] not-italic">.</span> OS</h1>
           <p className="text-[10px] text-[#D4AF37] uppercase tracking-[0.5em] font-bold border border-[#D4AF37]/30 px-4 py-1.5 rounded-full bg-[#D4AF37]/10 mt-3">
              Staff Portal
           </p>
        </div>

        <div className="bg-[#121212] p-10 rounded-[40px] border border-white/5 shadow-2xl relative animate-fade-in-up" style={{ animationDelay: '0.1s' }}>
          {!isForcingChange ? (
            <form onSubmit={handleLogin} className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold text-white mb-2 tracking-wide">System Login</h2>
                <p className="text-xs text-gray-500 leading-relaxed">請輸入您的內部員工電話與密碼以存取大後台與收銀系統。</p>
              </div>

              <div className="space-y-4 pt-2">
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">Phone Number (員工電話)</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                      <i className="fa-solid fa-phone text-gray-500 text-sm"></i>
                    </div>
                    <input 
                      type="tel" 
                      required 
                      value={phone} 
                      onChange={e => setPhone(e.target.value)} 
                      className="w-full bg-black border border-white/10 p-4 pl-12 rounded-2xl text-white outline-none focus:border-[#D4AF37] transition-colors text-sm font-mono tracking-widest" 
                      placeholder="98765432" 
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">Password (登入密碼)</label>
                  <div className="relative flex items-center">
                    <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                      <i className="fa-solid fa-lock text-gray-500 text-sm"></i>
                    </div>
                    <input 
                      type={showPassword ? "text" : "password"} 
                      required 
                      value={password} 
                      onChange={e => setPassword(e.target.value)} 
                      className="w-full bg-black border border-white/10 p-4 pl-12 pr-12 rounded-2xl text-white outline-none focus:border-[#D4AF37] transition-colors text-sm font-mono tracking-widest" 
                      placeholder="••••••••" 
                    />
                    <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-4 text-gray-500 hover:text-white transition-colors">
                      {showPassword ? <i className="fa-solid fa-eye-slash text-sm"></i> : <i className="fa-solid fa-eye text-sm"></i>}
                    </button>
                  </div>
                </div>
              </div>

              <button type="submit" disabled={loading} className="w-full bg-white text-black font-black py-4 rounded-2xl uppercase tracking-widest text-xs hover:bg-[#D4AF37] transition-all shadow-[0_0_20px_rgba(255,255,255,0.1)] hover:shadow-[0_0_20px_rgba(212,175,55,0.3)] disabled:opacity-50 mt-2">
                {loading ? "Authenticating..." : "登入系統"}
              </button>
            </form>
          ) : (
            <form onSubmit={handleForceChangeSubmit} className="space-y-6">
              <div className="bg-[#D4AF37]/10 border border-[#D4AF37]/20 p-4 rounded-2xl text-[#D4AF37] text-xs font-bold leading-relaxed flex items-start gap-3">
                 <div className="mt-0.5"><i className="fa-solid fa-triangle-exclamation text-base"></i></div>
                 <p>系統偵測到您是<strong>首次登入系統</strong>。<br/>為保障您個人帳號資產與發佣安全，建議立即變更密碼。</p>
              </div>

              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-400 uppercase tracking-widest ml-1">設定全新個人密碼 (New Password)</label>
                  <div className="relative flex items-center">
                    <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                      <i className="fa-solid fa-key text-gray-500 text-sm"></i>
                    </div>
                    <input 
                      type={showNewPassword ? "text" : "password"} 
                      required 
                      minLength={6} 
                      className="w-full bg-black border border-white/10 p-4 pl-12 pr-12 rounded-2xl text-white outline-none focus:border-[#D4AF37] text-sm" 
                      placeholder="輸入至少 6 位數新密碼" 
                      value={newPassword} 
                      onChange={e => setNewPassword(e.target.value)} 
                    />
                    <button type="button" onClick={() => setShowNewPassword(!showNewPassword)} className="absolute right-4 text-gray-500 hover:text-white transition-colors">
                      {showNewPassword ? <i className="fa-solid fa-eye-slash text-sm"></i> : <i className="fa-solid fa-eye text-sm"></i>}
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-400 uppercase tracking-widest ml-2">確認新密碼 (Confirm Password)</label>
                  <div className="relative flex items-center">
                    <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                      <i className="fa-solid fa-lock text-gray-500 text-sm"></i>
                    </div>
                    <input 
                      type={showConfirmPassword ? "text" : "password"} 
                      required 
                      minLength={6} 
                      className="w-full bg-black border border-white/10 p-4 pl-12 pr-12 rounded-2xl text-white outline-none focus:border-[#D4AF37] text-sm" 
                      placeholder="再次輸入新密碼" 
                      value={confirmPassword} 
                      onChange={e => setConfirmPassword(e.target.value)} 
                    />
                    <button type="button" onClick={() => setShowConfirmPassword(!showConfirmPassword)} className="absolute right-4 text-gray-500 hover:text-white transition-colors">
                      {showConfirmPassword ? <i className="fa-solid fa-eye-slash text-sm"></i> : <i className="fa-solid fa-eye text-sm"></i>}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-4 pt-2">
                 <div className="flex gap-3">
                   <button type="button" onClick={handleSkipChange} disabled={loading} className="flex-1 bg-white/5 hover:bg-white/10 border border-white/10 text-gray-400 hover:text-white py-4 rounded-2xl font-bold text-xs transition-colors">
                     暫不修改
                   </button>
                   <button type="submit" disabled={loading} className="flex-[2] bg-[#D4AF37] text-black font-black py-4 rounded-2xl text-xs flex items-center justify-center transition-all shadow-xl">
                      {loading ? "更新中..." : "確認修改並登入"}
                   </button>
                 </div>
                 
                 <button type="button" onClick={handleReLogin} disabled={loading} className="text-[10px] text-gray-500 hover:text-[#D4AF37] transition-colors underline underline-offset-4 mt-2">
                   <i className="fa-solid fa-rotate-right mr-1"></i> 憑證過期或卡住？點此重新登入
                 </button>
              </div>
            </form>
          )}
        </div>
        
        <div className="text-center mt-8 animate-fade-in-up" style={{ animationDelay: '0.2s' }}>
           <Link href="/login" className="text-[10px] text-gray-600 uppercase tracking-[0.3em] hover:text-white transition-colors flex items-center justify-center gap-2">
              <i className="fa-solid fa-arrow-left"></i> 返回客戶專屬入口
           </Link>
        </div>
      </div>

      <style jsx>{`
        .animate-fade-in-up { animation: fadeInUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) both; }
        @keyframes fadeInUp { 
          from { opacity: 0; transform: translateY(20px); } 
          to { opacity: 1; transform: translateY(0); } 
        }
      `}</style>
    </div>
  );
}
