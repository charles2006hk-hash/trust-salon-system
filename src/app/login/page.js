"use client";

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { auth, db } from '@/lib/firebase';
import { 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  onAuthStateChanged,
  updatePassword
} from 'firebase/auth';
import { 
  collection, query, where, getDocs, doc, getDoc, setDoc, updateDoc, writeBatch, limit
} from 'firebase/firestore';
import { Toaster, toast } from 'react-hot-toast';
import Link from 'next/link';

// 防止浮點數運算誤差的金額四捨五入工具 (精確至小數點後兩位)
const roundMoney = (val) => Math.round((Number(val) || 0) * 100) / 100;

export default function LoginPage() {
  const router = useRouter();
  
  // 使用 Ref 鎖定表單提交期間的狀態，防止 onAuthStateChanged 在帳號遷移/註冊中途觸發提前跳轉
  const isSubmittingRef = useRef(false);

  const [step, setStep] = useState('login'); // 'login' | 'forceChange' | 'register'
  const [loading, setLoading] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);

  const [countryCode, setCountryCode] = useState('+852');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [pin, setPin] = useState('');
  
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');

  const [showPin, setShowPin] = useState(false);
  const [showNewPin, setShowNewPin] = useState(false);
  const [showConfirmPin, setShowConfirmPin] = useState(false);

  const [formData, setFormData] = useState({
    name: '', birthMonth: '', gender: '', interest: ''
  });

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      // 若正在執行手動登入、遷移或註冊流程，交由表單函式自行控制導向
      if (isSubmittingRef.current) return;

      if (user && step === 'login') {
        try {
          const docSnap = await getDoc(doc(db, 'users', user.uid));
          if (docSnap.exists()) {
            const userData = docSnap.data();

            if (userData.status === 'suspended') {
              await auth.signOut();
              toast.error("⚠️ 此帳戶已被停權，如有疑問請聯繫門市人員");
              setLoading(false);
              setPageLoading(false);
              return;
            }
            
            if (userData.isFirstLogin === true) {
              setStep('forceChange');
              setLoading(false);
              setPageLoading(false);
              return;
            }

            if (['admin', 'manager', 'staff', 'reception'].includes(userData.role)) {
              router.push('/admin'); 
            } else {
              router.push('/dashboard'); 
            }
          } else {
            setPageLoading(false);
          }
        } catch (error) {
          console.error("資料讀取失敗:", error);
          setLoading(false);
          setPageLoading(false);
        }
      } else {
        setPageLoading(false);
      }
    });
    return () => unsubscribe();
  }, [router, step]);

  // 正規化電話與虛擬信箱（自動剔除使用者誤填的重複國碼前綴）
  const getFormattedData = () => {
    let cleanPhone = phoneNumber.replace(/\D/g, ''); 
    const cleanCountry = countryCode.replace(/\D/g, ''); 

    // 防呆：若選了 +852 又在輸入框連打 85298765432，自動去重
    if (cleanPhone.startsWith(cleanCountry) && cleanPhone.length > 8) {
      cleanPhone = cleanPhone.slice(cleanCountry.length);
    }
    
    const fullPhone = `${cleanCountry}${cleanPhone}`; 
    const formattedPhoneForDB = `+${fullPhone}`;
    const virtualEmail = `${fullPhone}@trustsalon.com`;

    // 涵蓋所有歷史可能存於 Firestore 的電話格式（控制在 10 組內以符合 Firestore 'in' 限制）
    const phoneVariants = [...new Set([
      formattedPhoneForDB,
      fullPhone,
      cleanPhone,
      `-${fullPhone}`
    ])].filter(Boolean);
    
    return { cleanPhone, fullPhone, formattedPhoneForDB, virtualEmail, phoneVariants };
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    const { cleanPhone, formattedPhoneForDB, virtualEmail, phoneVariants } = getFormattedData();

    if (!cleanPhone || cleanPhone.length < 6) return toast.error("請輸入有效的手機號碼");
    if (!/^\d{6}$/.test(pin)) return toast.error("PIN 碼必須為 6 位數字");

    setLoading(true);
    isSubmittingRef.current = true;
    const toastId = toast.loading("安全驗證中...");

    try {
      // 1. 優先嘗試標準 Firebase Auth 登入
      const userCredential = await signInWithEmailAndPassword(auth, virtualEmail, pin);
      const uid = userCredential.user.uid;
      const d = await getDoc(doc(db, 'users', uid));
      
      if (d.exists()) {
        const uData = d.data();
        if (uData.status === 'suspended') {
          await auth.signOut();
          toast.error("⚠️ 此帳戶已被停權，請聯繫門市人員", { id: toastId });
          return;
        }
        if (uData.isFirstLogin === true) {
          toast.dismiss(toastId);
          setStep('forceChange');
        } else {
          toast.success("登入成功！", { id: toastId });
          router.push(['admin', 'manager', 'staff', 'reception'].includes(uData.role) ? '/admin' : '/dashboard');
        }
      } else {
        // Auth 帳號已存在但尚無 users/{uid} 文件，導向 dashboard 交由自癒機制處理
        toast.success("登入成功！", { id: toastId });
        router.push('/dashboard');
      }
    } catch (error) {
      // 2. 若 Auth 驗證未過，判斷是「門市預建舊客首次開通 (Lazy Migration)」、「輸錯密碼」或「全新註冊」
      if (
        error.code === 'auth/user-not-found' || 
        error.code === 'auth/invalid-credential' || 
        error.code === 'auth/invalid-login-credentials'
      ) {
        try {
          // 強制帶入 limit(5)，配合 Firestore Security Rules 阻斷未授權整表爬蟲
          const q = query(
            collection(db, 'users'), 
            where('phoneNumber', 'in', phoneVariants),
            limit(5)
          );
          const snap = await getDocs(q);

          if (!snap.empty) {
            const matchedDocs = snap.docs;

            // 安全檢查：若舊檔已被停權，拒絕開通 Auth 憑證
            const isAnySuspended = matchedDocs.some(docItem => docItem.data().status === 'suspended');
            if (isAnySuspended) {
              toast.error("⚠️ 此帳戶已被停權，請聯繫門市人員", { id: toastId });
              return;
            }

            // 區分「已遷移綁定過 Auth 但打錯密碼」與「門市預建舊會員首次開通」
            const alreadyMigratedDoc = matchedDocs.find(docItem => Boolean(docItem.data().migratedAt || docItem.data().email));
            const expectedTempPin = cleanPhone.slice(-6);

            if (alreadyMigratedDoc && pin !== expectedTempPin) {
              toast.error("密碼錯誤，請重新輸入", { id: toastId });
              return;
            }

            if (!alreadyMigratedDoc && pin !== expectedTempPin) {
              toast.error("舊會員首次登入：請輸入手機號碼「最後 6 碼」作為預設密碼", { id: toastId });
              return;
            }

            // 嘗試建立 Auth 帳號；若回傳 email-already-in-use 代表此人早已開通過，單純是密碼打錯
            let newCred;
            try {
              newCred = await createUserWithEmailAndPassword(auth, virtualEmail, pin);
            } catch (createErr) {
              if (createErr.code === 'auth/email-already-in-use') {
                toast.error("密碼錯誤，請重新輸入（此號碼已設定過專屬密碼）", { id: toastId });
                return;
              }
              throw createErr;
            }

            const newUid = newCred.user.uid;

            // 精準合併所有同電話舊檔資產（確保 T-Dollar、分店子錢包 branchBalances、積分與套票無損繼承）
            let mergedTDollar = 0;
            let mergedPoints = 0;
            let mergedTotalTopUp = 0;
            let mergedBranchBalances = {};
            let mergedPackages = {};
            let bestDiscount = 1;
            let bestTier = '基本會員 (Basic)';
            let baseData = {};

            matchedDocs.forEach((dItem, idx) => {
              const data = dItem.data();
              if (idx === 0) baseData = { ...data };
              mergedTDollar = roundMoney(mergedTDollar + Number(data.tDollarBalance || 0));
              mergedPoints = roundMoney(mergedPoints + Number(data.points || 0));
              mergedTotalTopUp = roundMoney(mergedTotalTopUp + Number(data.totalTopUp || 0));

              if (data.branchBalances && Object.keys(data.branchBalances).length > 0) {
                Object.entries(data.branchBalances).forEach(([b, v]) => {
                  mergedBranchBalances[b] = roundMoney((mergedBranchBalances[b] || 0) + Number(v || 0));
                });
              } else if (Number(data.tDollarBalance || 0) > 0 && data.branch && data.branch !== 'ALL') {
                mergedBranchBalances[data.branch] = roundMoney(
                  (mergedBranchBalances[data.branch] || 0) + Number(data.tDollarBalance || 0)
                );
              }

              Object.entries(data.packageBalances || {}).forEach(([k, v]) => {
                mergedPackages[k] = (mergedPackages[k] || 0) + Number(v || 0);
              });

              if (Number(data.discount || 1) < bestDiscount) {
                bestDiscount = Number(data.discount);
                bestTier = data.tier || bestTier;
              } else if (bestTier === '基本會員 (Basic)' && data.tier && data.tier !== '基本會員 (Basic)') {
                bestTier = data.tier;
              }
            });

            // 原子批次寫入新 Auth UID 並刪除舊臨時 ID，徹底杜絕雙重餘額負債
            const migrateBatch = writeBatch(db);
            migrateBatch.set(doc(db, 'users', newUid), {
              ...baseData,
              phoneNumber: formattedPhoneForDB,
              email: virtualEmail,
              tDollarBalance: mergedTDollar,
              branchBalances: mergedBranchBalances,
              points: mergedPoints,
              totalTopUp: mergedTotalTopUp,
              tier: bestTier,
              discount: bestDiscount,
              packageBalances: mergedPackages,
              status: 'active',
              role: baseData.role || 'member',
              isFirstLogin: true, 
              migratedAt: new Date().toISOString()
            });

            const oldIds = [];
            matchedDocs.forEach(oldDoc => {
              if (oldDoc.id !== newUid) {
                oldIds.push(oldDoc.id);
                migrateBatch.delete(doc(db, 'users', oldDoc.id));
              }
            });
            await migrateBatch.commit();

            // 同步將舊臨時 ID 名下的歷史交易單歸戶至新 Auth UID（配合 Security Rules 僅更新 userId 欄位）
            try {
              for (const oldId of oldIds) {
                const txSnap = await getDocs(query(collection(db, 'transactions'), where('userId', '==', oldId)));
                if (!txSnap.empty && txSnap.size <= 450) {
                  const txBatch = writeBatch(db);
                  txSnap.docs.forEach(tDoc => {
                    txBatch.update(doc(db, 'transactions', tDoc.id), { userId: newUid });
                  });
                  await txBatch.commit();
                }
              }
            } catch (txSyncErr) {
              console.warn("歷史單據 userId 歸戶略過（客端雙重索引仍可正常讀取）:", txSyncErr);
            }

            toast.success("✅ 帳號安全升級成功！", { id: toastId });
            setStep('forceChange');
          } else {
            // users 表完全查無此電話：引導新客進入註冊步驟
            toast.dismiss(toastId);
            setStep('register');
          }
        } catch (migrationErr) {
          console.error("帳號遷移驗證錯誤:", migrationErr);
          toast.error("系統驗證異常，請確認網路或聯繫門市人員", { id: toastId });
        }
      } else if (error.code === 'auth/wrong-password') {
        toast.error("密碼錯誤，請重新輸入", { id: toastId });
      } else if (error.code === 'auth/too-many-requests') {
        toast.error("嘗試次數過多，請稍後再試", { id: toastId });
      } else {
        toast.error(`驗證失敗: ${error.message}`, { id: toastId });
      }
    } finally {
      isSubmittingRef.current = false;
      setLoading(false);
    }
  };

  const handleForceChangePin = async (e) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(newPin)) return toast.error("新密碼必須為 6 位數字");
    if (newPin === pin) return toast.error("新密碼不能與預設密碼相同");
    if (newPin !== confirmPin) return toast.error("兩次輸入的密碼不一致");

    setLoading(true);
    const toastId = toast.loading("正在為您加密並綁定專屬密碼...");
    try {
      const user = auth.currentUser;
      if (!user) throw new Error("遺失登入狀態，請重新整理");

      await updatePassword(user, newPin);
      await updateDoc(doc(db, 'users', user.uid), {
        isFirstLogin: false,
        updatedAt: new Date().toISOString()
      });

      toast.success("🔒 密碼設定成功！請妥善保存。", { id: toastId });
      router.push('/dashboard');
    } catch (error) {
      console.error(error);
      toast.error("密碼更新失敗，請重新登入後再試", { id: toastId });
    } finally {
      setLoading(false);
    }
  };

  const handleSkipChangePin = async () => {
    setLoading(true);
    const toastId = toast.loading("載入中...");
    try {
      const user = auth.currentUser;
      if (user) {
        await updateDoc(doc(db, 'users', user.uid), {
          isFirstLogin: false, 
          updatedAt: new Date().toISOString()
        });
      }
      toast.success("已跳過設定！", { id: toastId });
      router.push('/dashboard');
    } catch (error) {
      console.error(error);
      router.push('/dashboard'); 
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    if (!formData.name.trim() || !formData.birthMonth || !formData.gender || !formData.interest) {
      return toast.error("請填寫完整資料以完成註冊");
    }
    if (!/^\d{6}$/.test(pin)) {
      return toast.error("PIN 碼必須為 6 位數字");
    }

    setLoading(true);
    isSubmittingRef.current = true;
    const toastId = toast.loading("正在為您建立專屬檔案...");
    const { formattedPhoneForDB, virtualEmail } = getFormattedData();

    try {
      const newCred = await createUserWithEmailAndPassword(auth, virtualEmail, pin);
      const defaultExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
      
      // 補齊完整會員結構欄位，與 POS / Finance 雙錢包架構完全對齊
      await setDoc(doc(db, 'users', newCred.user.uid), {
        phoneNumber: formattedPhoneForDB,
        email: virtualEmail,
        name: formData.name.trim(),
        birthMonth: formData.birthMonth,
        gender: formData.gender,
        interest: formData.interest,
        tDollarBalance: 0,
        branchBalances: {},
        points: 0,
        totalTopUp: 0,
        tier: '基本會員 (Basic)',
        discount: 1,
        tDollarExpiry: defaultExpiry,
        packageBalances: {},
        branch: 'ALL',
        status: 'active',
        role: 'member',
        isFirstLogin: false, 
        createdAt: new Date().toISOString()
      });
      
      toast.success("註冊成功！歡迎加入會員", { id: toastId });
      router.push('/dashboard');
    } catch (error) {
      if (error.code === 'auth/email-already-in-use') {
        toast.error("此號碼已被註冊（剛才可能為密碼輸入錯誤），請返回重新登入", { id: toastId, duration: 5000 });
        setStep('login');
      } else {
        toast.error(`註冊失敗：${error.message}`, { id: toastId });
      }
    } finally {
      isSubmittingRef.current = false;
      setLoading(false); 
    }
  };

  if (pageLoading) return <div className="min-h-screen flex items-center justify-center bg-[#080808] text-[#D4AF37] tracking-widest text-xs uppercase">Security Check...</div>;

  return (
    <div className="bg-[#080808] min-h-screen text-gray-100 flex items-center justify-center p-6 font-sans selection:bg-[#D4AF37] selection:text-black">
      <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css" />
      <Toaster position="top-right" />
      
      <div className="w-full max-w-md">
        
        <div className="text-center mb-10">
          <h1 className="text-4xl font-black tracking-widest text-white italic mb-2">TRUST<span className="text-[#D4AF37] not-italic">.</span></h1>
          <p className="text-[10px] text-gray-500 uppercase tracking-[0.4em] font-bold">Member Portal</p>
        </div>

        <div className="bg-[#121212] p-8 md:p-10 rounded-[40px] border border-white/5 shadow-2xl relative overflow-hidden">
          <div className="absolute -top-10 -right-10 w-32 h-32 bg-[#D4AF37] opacity-10 rounded-full blur-3xl"></div>
          
          {step === 'login' && (
            <form onSubmit={handleLogin} className="space-y-6 relative z-10 animate-fade-in">
              <div>
                <h2 className="text-xl font-bold text-white mb-2 tracking-widest">Welcome</h2>
                <p className="text-[11px] text-gray-500 leading-relaxed">
                  請輸入電話與 6 位數 PIN 碼登入。<br/>
                  舊會員首次登入密碼為 <span className="text-[#D4AF37]">「手機號碼後 6 碼」</span>。
                </p>
              </div>
              
              <div className="space-y-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">Phone Number</label>
                  <div className="flex gap-2">
                    <select 
                      value={countryCode} 
                      onChange={e => setCountryCode(e.target.value)}
                      className="bg-black border border-white/10 p-4 rounded-2xl text-white text-sm font-mono focus:border-[#D4AF37] outline-none shrink-0"
                    >
                      <option value="+852">+852</option>
                      <option value="+853">+853</option>
                      <option value="+886">+886</option>
                      <option value="+86">+86</option>
                    </select>
                    <input 
                      type="tel" 
                      required 
                      value={phoneNumber} 
                      onChange={e => setPhoneNumber(e.target.value)} 
                      className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white outline-none focus:border-[#D4AF37] transition-colors font-mono tracking-widest" 
                      placeholder="98765432" 
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">6-Digit PIN</label>
                  <div className="relative">
                    <input 
                      type={showPin ? "text" : "password"} 
                      inputMode="numeric"
                      required 
                      maxLength={6} 
                      value={pin} 
                      onChange={e => setPin(e.target.value.replace(/\D/g, ''))} 
                      className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white outline-none focus:border-[#D4AF37] transition-colors font-mono tracking-[0.5em] text-center text-lg pr-12" 
                      placeholder="••••••" 
                    />
                    <button 
                      type="button" 
                      onClick={() => setShowPin(!showPin)} 
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-500 hover:text-[#D4AF37] transition-colors"
                    >
                      <i className={`fa-solid ${showPin ? 'fa-eye-slash' : 'fa-eye'}`}></i>
                    </button>
                  </div>
                </div>
              </div>

              <button type="submit" disabled={loading} className="w-full bg-white text-black font-black py-4 rounded-2xl uppercase tracking-widest text-[10px] hover:bg-[#D4AF37] transition-all shadow-xl disabled:opacity-50 active:scale-95">
                {loading ? "安全驗證中..." : "驗證並登入"}
              </button>
            </form>
          )}

          {step === 'forceChange' && (
            <form onSubmit={handleForceChangePin} className="space-y-5 relative z-10 animate-fade-in">
              <div className="text-center mb-6">
                <div className="w-12 h-12 rounded-full bg-[#D4AF37]/20 text-[#D4AF37] flex items-center justify-center mx-auto mb-3 text-xl">
                  <i className="fa-solid fa-lock"></i>
                </div>
                <h3 className="text-xl font-black text-white italic">首次登入安全建議</h3>
                <p className="text-[11px] text-gray-400 mt-2 leading-relaxed">
                  為保護您的資產，強烈建議您設定一組只有您自己知道的專屬 6 位數 PIN 碼。
                </p>
              </div>

              <div className="space-y-4">
                <div className="space-y-1">
                  <label className="text-[10px] text-gray-400 font-bold uppercase tracking-widest ml-1">設定全新 6 位數字</label>
                  <div className="relative">
                    <input 
                      type={showNewPin ? "text" : "password"} 
                      inputMode="numeric"
                      required 
                      maxLength={6} 
                      value={newPin} 
                      onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))} 
                      placeholder="••••••" 
                      className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white text-center font-mono font-bold text-xl tracking-[0.5em] outline-none focus:border-[#D4AF37] transition-colors pr-12" 
                    />
                    <button 
                      type="button" 
                      onClick={() => setShowNewPin(!showNewPin)} 
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-500 hover:text-[#D4AF37] transition-colors"
                    >
                      <i className={`fa-solid ${showNewPin ? 'fa-eye-slash' : 'fa-eye'}`}></i>
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] text-gray-400 font-bold uppercase tracking-widest ml-1">再次確認新密碼</label>
                  <div className="relative">
                    <input 
                      type={showConfirmPin ? "text" : "password"} 
                      inputMode="numeric"
                      required 
                      maxLength={6} 
                      value={confirmPin} 
                      onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))} 
                      placeholder="••••••" 
                      className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white text-center font-mono font-bold text-xl tracking-[0.5em] outline-none focus:border-[#D4AF37] transition-colors pr-12" 
                    />
                    <button 
                      type="button" 
                      onClick={() => setShowConfirmPin(!showConfirmPin)} 
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-500 hover:text-[#D4AF37] transition-colors"
                    >
                      <i className={`fa-solid ${showConfirmPin ? 'fa-eye-slash' : 'fa-eye'}`}></i>
                    </button>
                  </div>
                </div>
              </div>

              <div className="pt-2">
                <button type="submit" disabled={loading} className="w-full bg-[#D4AF37] text-black font-black py-4 rounded-2xl uppercase tracking-widest text-[10px] hover:scale-105 transition-all shadow-[0_0_20px_rgba(212,175,55,0.2)] disabled:opacity-50">
                  {loading ? "加密儲存中..." : "儲存專屬密碼並進入系統"}
                </button>
                
                <button 
                  type="button" 
                  onClick={handleSkipChangePin} 
                  disabled={loading}
                  className="w-full mt-4 bg-transparent border border-white/10 text-gray-400 font-bold py-3.5 rounded-2xl uppercase tracking-widest text-[10px] hover:text-white hover:bg-white/5 transition-all disabled:opacity-50"
                >
                  稍後再說 (跳過設定)
                </button>
              </div>
            </form>
          )}

          {step === 'register' && (
            <form onSubmit={handleRegister} className="space-y-5 relative z-10 animate-fade-in">
              <div className="border-b border-white/10 pb-4 mb-2">
                <h2 className="text-xl font-bold text-[#D4AF37] mb-1 tracking-widest italic">Create Profile</h2>
                <p className="text-[10px] text-gray-400 uppercase tracking-widest">完成填寫基本檔案</p> 
              </div>
              
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">1. 怎麼稱呼您？(Name)</label>
                <input type="text" required value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} className="w-full bg-black border border-white/10 p-3.5 rounded-xl text-white outline-none focus:border-[#D4AF37] transition-colors text-sm" placeholder="例如：陳大文 / Ivan" />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">2. 性別 (Gender)</label>
                  <select required value={formData.gender} onChange={e => setFormData({...formData, gender: e.target.value})} className="w-full bg-black border border-white/10 p-3.5 rounded-xl text-white outline-none focus:border-[#D4AF37] text-sm appearance-none">
                    <option value="" disabled>請選擇...</option>
                    <option value="male">男士</option>
                    <option value="female">女士</option>
                    <option value="secret">不願透露</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">3. 出生月份 (Month)</label>
                  <select required value={formData.birthMonth} onChange={e => setFormData({...formData, birthMonth: e.target.value})} className="w-full bg-black border border-white/10 p-3.5 rounded-xl text-white outline-none focus:border-[#D4AF37] text-sm appearance-none">
                    <option value="" disabled>生日月份</option>
                    {Array.from({length: 12}, (_, i) => i + 1).map(m => (
                      <option key={m} value={m}>{m} 月</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest ml-1">4. 最想體驗的服務？(Interest)</label>
                <select required value={formData.interest} onChange={e => setFormData({...formData, interest: e.target.value})} className="w-full bg-black border border-white/10 p-3.5 rounded-xl text-white outline-none focus:border-[#D4AF37] text-sm appearance-none">
                  <option value="" disabled>請選擇有興趣的項目...</option>
                  <option value="日系剪裁">✂️ 日系剪裁</option>
                  <option value="透明感染髮">🎨 透明感染髮</option>
                  <option value="電燙捲髮">✨ 電燙捲髮</option>
                  <option value="結構式護髮">💧 結構式護髮</option>
                  <option value="頭皮深層護理">🌿 頭皮深層護理</option>
                </select>
              </div>

              <div className="flex gap-3 mt-4">
                <button type="button" onClick={() => setStep('login')} className="px-5 bg-white/5 text-gray-400 font-bold py-4 rounded-xl uppercase tracking-widest text-[10px] hover:text-white transition-all">返回</button>
                <button type="submit" disabled={loading} className="flex-1 bg-[#D4AF37] text-black font-black py-4 rounded-xl uppercase tracking-widest text-[10px] hover:scale-105 transition-all shadow-[0_0_20px_rgba(212,175,55,0.2)] disabled:opacity-50">
                  {loading ? "處理中..." : "完成註冊並進入"}
                </button>
              </div>
            </form>
          )}

        </div>
        
        <div className="text-center mt-8">
           <Link href="/admin/login" className="text-[10px] text-gray-600 uppercase tracking-[0.3em] hover:text-[#D4AF37] transition-colors border-b border-white/5 pb-1">內部員工通道 (Staff Only)</Link>
        </div>
      </div>

      <style jsx>{`
        .animate-fade-in { animation: fadeIn 0.4s ease-in-out; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
      `}</style>
    </div>
  );
}
