"use client";

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { db, auth } from '@/lib/firebase';
import { doc, getDoc, collection, query, where, getDocs } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { Toaster, toast } from 'react-hot-toast';

export default function MemberRecordsPage() {
  const params = useParams();
  // 相容 Next.js 各版本動態路由參數讀取
  const memberId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [member, setMember] = useState(null);
  const [duplicateCount, setDuplicateCount] = useState(0); // 偵測是否有重複電話檔案
  const [activeTab, setActiveTab] = useState('topup'); // 'topup' | 'consume'
  const [allLogs, setAllLogs] = useState([]);

  // 分頁控制
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 20;

  useEffect(() => {
    if (!memberId) return;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user) return router.push('/login');
      try {
        const uSnap = await getDoc(doc(db, 'users', user.uid));
        if (uSnap.exists() && uSnap.data().role === 'member') {
          toast.error("⛔ 權限不足");
          return router.push('/dashboard');
        }
        await fetchMemberAndLogs(memberId);
      } catch (err) {
        console.error("Auth check error:", err);
        setLoading(false);
      }
    });
    return () => unsubscribe();
  }, [memberId]);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab]);

  const fetchMemberAndLogs = async (targetId) => {
    setLoading(true);
    try {
      const memberSnap = await getDoc(doc(db, 'users', targetId));
      if (!memberSnap.exists()) {
        toast.error("找不到此會員資料");
        return router.push('/admin/users');
      }
      const mData = { id: memberSnap.id, ...memberSnap.data() };
      setMember(mData);

      // 建立多重查詢條件：同時涵蓋 userId 與電話號碼（相容 +852 與純號碼及歷史舊單）
      const queries = [
        getDocs(query(collection(db, 'transactions'), where('userId', '==', targetId)))
      ];

      const rawPhone = mData.phoneNumber ? String(mData.phoneNumber).trim() : '';
      let phoneVariants = [];
      if (rawPhone && rawPhone !== 'Walk-in (無提供電話)') {
        const cleanPhone = rawPhone.replace(/^\+852/, '').trim();
        phoneVariants = [...new Set([rawPhone, cleanPhone, `+852${cleanPhone}`])].filter(Boolean);

        phoneVariants.forEach(p => {
          queries.push(getDocs(query(collection(db, 'transactions'), where('phoneNumber', '==', p))));
        });

        // 順便檢查 users 表是否有重複電話的分身帳號，提醒管理員
        const dupSnap = await getDocs(query(collection(db, 'users'), where('phoneNumber', 'in', phoneVariants)));
        if (dupSnap.size > 1) {
          setDuplicateCount(dupSnap.size);
        }
      }

      const snapshots = await Promise.all(queries);

      // 以 Transaction Document ID 進行 Map 去重合併
      const txMap = new Map();
      snapshots.forEach(snap => {
        snap.docs.forEach(d => {
          txMap.set(d.id, { id: d.id, ...d.data() });
        });
      });

      const mergedLogs = Array.from(txMap.values()).sort(
        (a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime()
      );

      setAllLogs(mergedLogs);
    } catch (error) {
      console.error("Fetch records error:", error);
      toast.error("讀取紀錄失敗：" + error.message);
    } finally {
      setLoading(false);
    }
  };

  // Tab 1：充值與購買套票紀錄
  const topupLogs = allLogs.filter(
    tx => tx.type === 'topup' ||
          tx.type === 'buy_package' ||
          (tx.type === 'admin_adjustment' && Number(tx.tDollarAdded) > 0)
  );

  // Tab 2：消費紀錄（排除內部 assistant_bonus 助手獎金單）
  const consumeLogs = allLogs.filter(
    tx => ['deduct', 'member_cash', 'walkin_cash', 'deduct_package', 'deduct_points'].includes(tx.type) ||
          (tx.type === 'admin_adjustment' && Number(tx.tDollarAdded) < 0)
  );

  const currentList = activeTab === 'topup' ? topupLogs : consumeLogs;
  const totalPages = Math.max(1, Math.ceil(currentList.length / itemsPerPage));
  const paginatedList = currentList.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  if (loading) {
    return <div className="min-h-screen bg-[#080808] flex items-center justify-center text-[#D4AF37] font-bold">載入會員紀錄中...</div>;
  }

  return (
    <div className="min-h-screen bg-[#080808] text-gray-200 p-6 md:p-10 font-sans pb-24">
      <Toaster position="top-right" />
      <div className="max-w-6xl mx-auto">
        
        <div className="flex items-center justify-between mb-6">
          <button
            onClick={() => router.push('/admin/users')}
            className="bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-2 rounded-xl text-xs font-bold tracking-widest transition flex items-center gap-2"
          >
            <i className="fa-solid fa-arrow-left"></i> 返回會員管理
          </button>
          <span className="text-[10px] text-gray-500 font-bold uppercase tracking-widest">
            唯讀稽核模式 (Read-Only)
          </span>
        </div>

        {/* 若偵測到資料庫有重複電話帳號，主動提示管理員 */}
        {duplicateCount > 1 && (
          <div className="mb-6 bg-amber-950/40 border border-amber-500/40 p-4 rounded-2xl flex items-center gap-3 text-xs text-amber-300">
            <i className="fa-solid fa-triangle-exclamation text-amber-400 text-base"></i>
            <span>
              系統偵測到此電話號碼共有 <strong>{duplicateCount}</strong> 個重複會員檔案。本頁已自動為您合併顯示該電話的所有歷史交易；建議稍後於「用戶與權限」搜尋電話並清理多餘空帳號。
            </span>
          </div>
        )}

        {member && (
          <div className="bg-[#121212] p-6 md:p-8 rounded-[32px] border border-[#D4AF37]/30 mb-8 shadow-2xl grid grid-cols-1 md:grid-cols-5 gap-6 items-center">
            <div className="md:col-span-2">
              <p className="text-[10px] text-gray-500 font-bold uppercase tracking-widest mb-1">會員姓名 / 電話</p>
              <h1 className="text-2xl font-black text-white">{member.name || '未設定姓名'}</h1>
              <p className="text-sm font-mono text-gray-400 mt-1">{member.phoneNumber || '無電話'}</p>
            </div>
            <div>
              <p className="text-[10px] text-gray-500 font-bold uppercase tracking-widest mb-1">所屬店鋪</p>
              <span className="inline-block bg-green-500/10 text-green-400 border border-green-500/30 px-3 py-1 rounded-lg text-xs font-bold">
                📍 {member.branch === 'ALL' ? '全域通' : (member.branch || '未設定')}
              </span>
            </div>
            <div>
              <p className="text-[10px] text-[#D4AF37] font-bold uppercase tracking-widest mb-1">當前 T-DOLLAR 餘額</p>
              <p className="text-3xl font-black font-mono text-[#D4AF37]">
                ${Math.round(Number(member.tDollarBalance || 0)).toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-[10px] text-blue-400 font-bold uppercase tracking-widest mb-1">積分 POINTS</p>
              <p className="text-3xl font-black font-mono text-white">
                {Math.round(Number(member.points || 0)).toLocaleString()}
              </p>
            </div>
          </div>
        )}

        <div className="flex gap-2 mb-6 bg-[#121212] p-1.5 rounded-2xl border border-white/5 inline-flex">
          <button
            onClick={() => setActiveTab('topup')}
            className={`px-6 py-3 rounded-xl text-xs font-bold transition-all ${
              activeTab === 'topup' ? 'bg-[#D4AF37] text-black shadow-lg' : 'text-gray-400 hover:text-white'
            }`}
          >
            💰 充值紀錄 ({topupLogs.length})
          </button>
          <button
            onClick={() => setActiveTab('consume')}
            className={`px-6 py-3 rounded-xl text-xs font-bold transition-all ${
              activeTab === 'consume' ? 'bg-white text-black shadow-lg' : 'text-gray-400 hover:text-white'
            }`}
          >
            ✂️ 消費紀錄 ({consumeLogs.length})
          </button>
        </div>

        <div className="bg-[#121212] rounded-[32px] border border-white/5 overflow-hidden shadow-2xl">
          <div className="overflow-x-auto">
            {activeTab === 'topup' ? (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[10px] text-gray-500 uppercase tracking-widest border-b border-white/10 bg-black/30">
                    <th className="p-5 font-bold">操作日期時間</th>
                    <th className="p-5 font-bold">類型 / 付款方式</th>
                    <th className="p-5 font-bold text-right">充值金額</th>
                    <th className="p-5 font-bold text-right">充值後 T-DOLLAR 新餘額</th>
                    <th className="p-5 font-bold">操作店鋪</th>
                    <th className="p-5 font-bold">操作員</th>
                  </tr>
                </thead>
                <tbody className="text-sm">
                  {paginatedList.map(tx => (
                    <tr key={tx.id} className="border-b border-white/5 hover:bg-white/[0.02]">
                      <td className="p-5 font-mono text-xs text-gray-400">
                        {tx.timestamp ? new Date(tx.timestamp).toLocaleString('zh-HK') : '--'}
                      </td>
                      <td className="p-5 text-xs text-gray-300">
                        {tx.type === 'buy_package'
                          ? `🎫 購買套票：${tx.packageName} (+${tx.gridsAdded}格)`
                          : tx.type === 'admin_adjustment'
                          ? `🔧 手動調整 (${tx.note || '無備註'})`
                          : `💰 儲值 (${tx.paymentMethod || 'Cash'})`}
                      </td>
                      <td className="p-5 font-mono font-bold text-green-400 text-right">
                        +${Math.round(Number(tx.tDollarAdded || tx.amountPaidHKD || 0)).toLocaleString()}
                      </td>
                      <td className="p-5 font-mono font-bold text-[#D4AF37] text-right">
                        {tx.balanceAfter !== undefined ? `$${Math.round(Number(tx.balanceAfter)).toLocaleString()}` : '--'}
                      </td>
                      <td className="p-5 text-xs font-bold text-gray-300">{tx.branch || '未指定'}</td>
                      <td className="p-5 text-xs text-gray-400">{tx.operatorName || tx.adminName || '--'}</td>
                    </tr>
                  ))}
                  {paginatedList.length === 0 && (
                    <tr><td colSpan="6" className="p-12 text-center text-gray-600 font-bold">尚無充值紀錄</td></tr>
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[10px] text-gray-500 uppercase tracking-widest border-b border-white/10 bg-black/30">
                    <th className="p-5 font-bold">消費日期時間</th>
                    <th className="p-5 font-bold text-right">消費金額</th>
                    <th className="p-5 font-bold">消費項目</th>
                    <th className="p-5 font-bold text-right">消費後剩餘 T-DOLLAR 餘額</th>
                    <th className="p-5 font-bold">消費店鋪</th>
                    <th className="p-5 font-bold">操作員</th>
                    <th className="p-5 font-bold">備註</th>
                  </tr>
                </thead>
                <tbody className="text-sm">
                  {paginatedList.map(tx => (
                    <tr key={tx.id} className="border-b border-white/5 hover:bg-white/[0.02]">
                      <td className="p-5 font-mono text-xs text-gray-400">
                        {tx.timestamp ? new Date(tx.timestamp).toLocaleString('zh-HK') : '--'}
                      </td>
                      <td className="p-5 font-mono font-bold text-white text-right">
                        {tx.type === 'deduct_package'
                          ? `-${tx.deductedGrids || 1} 次`
                          : tx.type === 'deduct_points'
                          ? `-${Math.round(Number(tx.pointsDeducted || 0))} PTS`
                          : `-$${Math.round(Number(tx.amount || Math.abs(tx.tDollarAdded || 0))).toLocaleString()}`}
                      </td>
                      <td className="p-5 font-bold text-gray-200">
                        {tx.service || tx.packageName || '一般消費'}
                        {tx.stylist && <span className="ml-2 text-[10px] text-[#D4AF37] bg-white/5 px-2 py-0.5 rounded">✂️ {tx.stylist}</span>}
                      </td>
                      <td className="p-5 font-mono font-bold text-[#D4AF37] text-right">
                        {tx.balanceAfter !== undefined ? `$${Math.round(Number(tx.balanceAfter)).toLocaleString()}` : '--'}
                      </td>
                      <td className="p-5 text-xs font-bold text-gray-300">{tx.branch || '未指定'}</td>
                      <td className="p-5 text-xs text-gray-400">{tx.operatorName || tx.stylist || '--'}</td>
                      <td className="p-5 text-xs text-gray-500">
                        {tx.note || (tx.type === 'member_cash' ? '現金/刷卡結帳' : tx.type === 'deduct_package' ? '套票扣次' : tx.type === 'deduct' ? 'T-Dollar 扣帳' : '--')}
                      </td>
                    </tr>
                  ))}
                  {paginatedList.length === 0 && (
                    <tr><td colSpan="7" className="p-12 text-center text-gray-600 font-bold">尚無消費紀錄</td></tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {totalPages > 1 && (
            <div className="p-4 px-6 border-t border-white/10 flex justify-between items-center bg-black/20">
              <p className="text-[10px] text-gray-500 font-bold uppercase tracking-widest">
                第 {currentPage} / {totalPages} 頁（共 {currentList.length} 筆）
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="px-4 py-2 bg-white/5 hover:bg-white/10 disabled:opacity-30 rounded-xl text-xs font-bold"
                >
                  上一頁
                </button>
                <button
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="px-4 py-2 bg-white/5 hover:bg-white/10 disabled:opacity-30 rounded-xl text-xs font-bold"
                >
                  下一頁
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
